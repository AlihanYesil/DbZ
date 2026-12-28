import { DbEngine } from '../types/db'

/** UTF-8 / UTF-16 (SSMS çıktısı) okunur; UTF-8 değilse Türkçe ANSI varsayılır. */
export function decodeSqlFile(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes)
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return new TextDecoder('windows-1254').decode(bytes)
  }
}

/** SQL Server'da `GO` satırları dosyayı parçalara böler; diğerlerinde dosya tek parça gider. */
export function splitBatches(sql: string, engine: DbEngine): string[] {
  const parts = engine === 'mssql' ? sql.split(/^[ \t]*GO[ \t]*(?:--.*)?\r?$/gim) : [sql]
  return parts.filter((p) => p.trim() !== '')
}
