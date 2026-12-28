// İkili dosya kaydetme. Mevcut `file.save` komutu yalnızca metin yazdığı için WebView2'nin kendi penceresi kullanılır.
type Writable = { write: (data: Blob) => Promise<void>; close: () => Promise<void> }
type FileHandle = { name: string; createWritable: () => Promise<Writable> }

/**
 * Kayıt penceresi kullanıcı tıklamasıyla hemen açılmalı; bu yüzden içerik sonradan üretilir.
 * İptal edilirse null döner.
 */
export async function saveBinary(filename: string, description: string, ext: string, build: () => Promise<Uint8Array>) {
  const picker = (window as unknown as { showSaveFilePicker?: (o: object) => Promise<FileHandle> }).showSaveFilePicker
  let handle: FileHandle | null = null
  if (picker) {
    try {
      handle = await picker({ suggestedName: filename, types: [{ description, accept: { 'application/octet-stream': [ext] } }] })
    } catch (e) {
      if ((e as Error).name === 'AbortError') return null
      throw e
    }
  }
  const blob = new Blob([(await build()) as BlobPart], { type: 'application/octet-stream' })
  if (handle) {
    const out = await handle.createWritable()
    await out.write(blob)
    await out.close()
    return handle.name
  }
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000)
  return filename
}
