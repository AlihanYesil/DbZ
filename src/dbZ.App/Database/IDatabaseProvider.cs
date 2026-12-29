using System.Data;
using System.Data.Common;
using System.Text.Json;
using dbZ.Models;

namespace dbZ.Database;

public interface IDatabaseProvider
{
    Task<ConnectionTestResult> TestConnectionAsync(ConnectionProfile profile, CancellationToken ct);
    Task<List<DatabaseInfo>> ListDatabasesAsync(ConnectionProfile profile, CancellationToken ct);
    Task<List<SchemaInfo>> ListSchemasAsync(ConnectionProfile profile, string database, CancellationToken ct);
    Task<List<DbObjectInfo>> ListObjectsAsync(ConnectionProfile profile, string database, string schema, CancellationToken ct);
    Task<TableStructure> GetTableStructureAsync(ConnectionProfile profile, string database, string schema, string table, CancellationToken ct);
    Task<SchemaDiagram> GetSchemaDiagramAsync(ConnectionProfile profile, string database, string schema, CancellationToken ct);
    Task<List<CompletionItem>> GetCompletionsAsync(ConnectionProfile profile, string database, CancellationToken ct);
    Task<QueryResult> ExecuteQueryAsync(ConnectionProfile profile, string database, string sql, int maxRows, string requestId, CancellationToken ct);
    Task<QueryResult> GetTableDataAsync(ConnectionProfile profile, TableDataRequest request, CancellationToken ct);
    Task<DataChangesResult> ApplyChangesAsync(ConnectionProfile profile, DataChangesRequest request, bool previewOnly, CancellationToken ct);
}

public static class ReaderHelper
{
    /// <summary>Dışa aktarma ister: ikili veriler kısaltılmaz.</summary>
    public static readonly AsyncLocal<bool> FullValues = new();

    private const int BinaryShown = 8192;

    public static (List<ResultColumn> Columns, List<object?[]> Rows, bool Truncated) ReadResultSet(
        DbDataReader reader, int maxRows, CancellationToken ct)
    {
        var fieldCount = reader.FieldCount;
        var columns = new List<ResultColumn>(fieldCount);

        for (var i = 0; i < fieldCount; i++)
        {
            var dataType = "";
            try { dataType = reader.GetDataTypeName(i); } catch { }
            Type? known = null;
            try { known = reader.GetFieldType(i); } catch { }
            var fieldType = known ?? typeof(object);
            var lowerType = dataType.ToLowerInvariant();

            columns.Add(new ResultColumn
            {
                Name = string.IsNullOrEmpty(reader.GetName(i)) ? $"column_{i + 1}" : reader.GetName(i),
                DataType = dataType,
                IsNumeric = IsNumericType(fieldType, lowerType),
                IsBoolean = fieldType == typeof(bool) || lowerType is "bool" or "boolean" or "bit",
                IsJson = lowerType is "json" or "jsonb",
                IsDate = fieldType == typeof(DateTime) || fieldType == typeof(DateTimeOffset) ||
                         fieldType == typeof(DateOnly) || fieldType == typeof(TimeOnly) ||
                         lowerType.Contains("date") || lowerType.Contains("time"),
                IsBinary = fieldType == typeof(byte[]) || lowerType is "bytea" or "varbinary" or "binary" or "image",
            });
        }

        var rows = new List<object?[]>(Math.Min(maxRows > 0 ? maxRows : 256, 1024));
        var truncated = false;
        var raw = new object[fieldCount];

        while (reader.Read())
        {
            ct.ThrowIfCancellationRequested();
            if (maxRows > 0 && rows.Count >= maxRows)
            {
                truncated = true;
                break;
            }

            try { reader.GetValues(raw); }
            catch { for (var i = 0; i < fieldCount; i++) raw[i] = ReadValue(reader, i); }
            var row = new object?[fieldCount];
            for (var i = 0; i < fieldCount; i++)
            {
                row[i] = NormalizeValue(raw[i]);
            }
            rows.Add(row);
        }

        return (columns, rows, truncated);
    }

    // .NET türüne sığmayan değerler (büyük decimal, CLR türleri) sağlayıcıya özgü biçimde okunur
    private static object ReadValue(DbDataReader reader, int i)
    {
        if (reader.IsDBNull(i)) return DBNull.Value;
        try { return reader.GetValue(i); }
        catch (Exception first)
        {
            try
            {
                var type = reader.GetDataTypeName(i).ToLowerInvariant();
                if (reader is Microsoft.Data.SqlClient.SqlDataReader sql)
                {
                    if (type is "decimal" or "numeric") return sql.GetSqlDecimal(i).ToString();
                    return sql.GetSqlBytes(i).Value; // geography, geometry, hierarchyid
                }
                if (reader is MySqlConnector.MySqlDataReader my && type.StartsWith("decimal")) return my.GetMySqlDecimal(i).ToString();
                return reader.GetProviderSpecificValue(i).ToString() ?? "";
            }
            catch { return Msg.T("(okunamadı: ", "(unreadable: ") + first.Message.Split('\n')[0] + ")"; }
        }
    }

    public static object? NormalizeValue(object? val)
    {
        if (val == null || val is DBNull) return null;
        return val switch
        {
            bool or byte or sbyte or short or ushort or int or uint or long or ulong or float or double or decimal or string =>
                val is double d && (double.IsNaN(d) || double.IsInfinity(d)) ? d.ToString() :
                val is float f && (float.IsNaN(f) || float.IsInfinity(f)) ? f.ToString() :
                val is decimal m ? m.ToString(System.Globalization.CultureInfo.InvariantCulture) :
                val is long l && (l > 9007199254740991L || l < -9007199254740991L) ? l.ToString() : // preserve JS int64 precision (Math.Abs long.MinValue değerinde patlar)
                val is ulong u && u > 9007199254740991UL ? u.ToString() :
                val,
            Guid g => g.ToString(),
            DateTime dt => dt.Kind == DateTimeKind.Unspecified
                ? dt.ToString("yyyy-MM-dd HH:mm:ss.FFFFFFF", System.Globalization.CultureInfo.InvariantCulture)
                : dt.ToString("o"),
            DateTimeOffset dto => dto.ToString("o"),
            DateOnly d => d.ToString("yyyy-MM-dd"),
            TimeOnly t => t.ToString("HH:mm:ss.FFFFFFF", System.Globalization.CultureInfo.InvariantCulture),
            TimeSpan ts => ts.ToString(),
            byte[] bytes => FullValues.Value || bytes.Length <= BinaryShown
                ? $"0x{Convert.ToHexString(bytes)}"
                : $"0x{Convert.ToHexString(bytes.AsSpan(0, 32))}… ({bytes.Length:N0} B)",
            _ => val.ToString(),
        };
    }

    public static object? UnwrapJsonValue(object? value)
    {
        if (value == null) return DBNull.Value;
        if (value is not JsonElement el) return value;

        return el.ValueKind switch
        {
            JsonValueKind.Null or JsonValueKind.Undefined => DBNull.Value,
            JsonValueKind.True => true,
            JsonValueKind.False => false,
            JsonValueKind.Number => el.TryGetInt64(out var l) ? l :
                                    el.TryGetDecimal(out var dec) ? dec : el.GetDouble(),
            JsonValueKind.String => el.GetString() ?? "",
            _ => el.GetRawText(),
        };
    }

    public static string FormatSqlLiteral(object? value)
    {
        var unwrapped = UnwrapJsonValue(value);
        if (unwrapped == null || unwrapped is DBNull) return "NULL";
        return unwrapped switch
        {
            bool b => b ? "TRUE" : "FALSE",
            byte or sbyte or short or ushort or int or uint or long or ulong or float or double or decimal =>
                Convert.ToString(unwrapped, System.Globalization.CultureInfo.InvariantCulture) ?? "NULL",
            _ => $"'{unwrapped.ToString()!.Replace("'", "''")}'",
        };
    }

    private static bool IsNumericType(Type t, string lower) =>
        t == typeof(byte) || t == typeof(sbyte) || t == typeof(short) || t == typeof(ushort) ||
        t == typeof(int) || t == typeof(uint) || t == typeof(long) || t == typeof(ulong) ||
        t == typeof(float) || t == typeof(double) || t == typeof(decimal) ||
        lower.Contains("int") || lower.Contains("numeric") || lower.Contains("decimal") ||
        lower.Contains("float") || lower.Contains("double") || lower.Contains("money") ||
        lower.Contains("real");

    public static string DetectStatementType(string sql)
    {
        var span = sql.AsSpan().TrimStart();
        // Skip leading comments
        while (span.Length > 0)
        {
            if (span.StartsWith("--"))
            {
                var nl = span.IndexOf('\n');
                span = nl >= 0 ? span[(nl + 1)..].TrimStart() : ReadOnlySpan<char>.Empty;
            }
            else if (span.StartsWith("/*"))
            {
                var end = span.IndexOf("*/");
                span = end >= 0 ? span[(end + 2)..].TrimStart() : ReadOnlySpan<char>.Empty;
            }
            else break;
        }

        var endIdx = 0;
        while (endIdx < span.Length && char.IsLetter(span[endIdx])) endIdx++;
        return endIdx > 0 ? span[..endIdx].ToString().ToUpperInvariant() : "SQL";
    }
}
