using System.Data.Common;
using System.Globalization;

namespace dbZ.Database;

/// <summary>Tablo verisini kaydederken satırı bulma ve değeri sütun türüne çevirme.</summary>
public static class RowMatch
{
    public const string NotFound =
        "Satır veritabanında bulunamadı: başka biri değiştirmiş ya da silmiş olabilir. Hiçbir değişiklik kaydedilmedi; tabloyu yenileyin.";

    public static void RequireRow(int affected)
    {
        if (affected == 0) throw new InvalidOperationException(NotFound);
    }

    /// <summary>Sütun adı → (.NET türü, sunucu tür adı).</summary>
    public static async Task<Dictionary<string, (Type Type, string Name)>> ColumnsAsync(
        DbConnection conn, string table, CancellationToken ct, DbTransaction? tx = null)
    {
        await using var cmd = conn.CreateCommand();
        cmd.Transaction = tx;
        cmd.CommandText = $"SELECT * FROM {table} WHERE 1 = 0";
        await using var reader = await cmd.ExecuteReaderAsync(ct);
        var columns = new Dictionary<string, (Type, string)>(StringComparer.Ordinal);
        for (var i = 0; i < reader.FieldCount; i++)
        {
            var name = "";
            Type? type = null;
            try { name = reader.GetDataTypeName(i).ToLowerInvariant(); } catch { }
            try { type = reader.GetFieldType(i); } catch { }
            columns[reader.GetName(i)] = (type ?? typeof(object), name);
        }
        return columns;
    }

    /// <summary>Izgaradaki "0x…" metnini ikili sütun için bayta çevirir.</summary>
    public static object Bind(object? value, (Type Type, string Name) column)
    {
        var v = ReaderHelper.UnwrapJsonValue(value) ?? DBNull.Value;
        if (v is not string s) return v;
        var binary = column.Type == typeof(byte[]) || column.Name is "bytea" or "blob" or "varbinary" or "binary" or "image";
        if (!binary || !s.StartsWith("0x", StringComparison.OrdinalIgnoreCase)) return s;
        if (s.Contains('…'))
            throw new InvalidOperationException("Büyük ikili veri ekranda kısaltılmış olduğu için bu satır değiştirilemiyor.");
        return Convert.FromHexString(s.AsSpan(2));
    }

    public static string Text(object value) => Convert.ToString(value, CultureInfo.InvariantCulture) ?? "";
}
