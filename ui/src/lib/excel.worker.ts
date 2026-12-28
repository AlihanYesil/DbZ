// Excel okuma / yazma ayrı iş parçacığında: büyük dosyalarda pencere donmasın.
import { buildXlsx, readXlsx } from './excel'

self.onmessage = (e: MessageEvent) => {
  try {
    const job = e.data
    if (job.type === 'read') {
      self.postMessage({ result: readXlsx(job.data) })
    } else {
      const bytes = buildXlsx(job.columns, job.rows, job.options)
      self.postMessage({ result: bytes }, { transfer: [bytes.buffer as ArrayBuffer] })
    }
  } catch (error) {
    self.postMessage({ error: (error as Error).message })
  }
}
