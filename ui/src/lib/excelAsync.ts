// SheetJS yalnızca iş parçacığında yüklenir; her işten sonra kapatılıp belleği geri verilir.
import type { CellValue, ResultColumn } from '../types/db'
import type { Sheet } from './sheetRows'
import { L, lang } from '../i18n'

function run<T>(job: object, transfer: Transferable[] = []): Promise<T> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./excel.worker.ts', import.meta.url), { type: 'module', name: lang })
    const finish = (done: () => void) => {
      worker.terminate()
      done()
    }
    worker.onmessage = (e) => finish(() => (e.data.error ? reject(new Error(e.data.error)) : resolve(e.data.result)))
    worker.onerror = (e) => finish(() => reject(new Error(e.message || L('Excel işlenemedi'))))
    worker.postMessage(job, transfer)
  })
}

export const readXlsxAsync = (data: ArrayBuffer) => run<Sheet[]>({ type: 'read', data }, [data])

export const buildXlsxAsync = (
  columns: ResultColumn[],
  rows: CellValue[][],
  options: { headers: boolean; blankZero: boolean; sheetName: string }
) => run<Uint8Array>({ type: 'write', columns, rows, options })
