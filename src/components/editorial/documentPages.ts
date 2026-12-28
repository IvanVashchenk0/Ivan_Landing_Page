import { useEffect, useState } from 'react'
import { ivanMedia, type DocumentRecord } from '../../data/editorial/index'

export function documentPage(record: DocumentRecord, page: number) {
  return ivanMedia(`${record.id}/page-${page}.webp`)
}

export function useDocumentText(record: DocumentRecord) {
  const [texts, setTexts] = useState<string[]>([])
  const [textFailed, setTextFailed] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    fetch(ivanMedia(`${record.id}/text.json`), { signal: controller.signal }).then(response => {
      if (!response.ok) throw new Error('Unavailable')
      return response.json() as Promise<string[]>
    }).then(setTexts).catch(error => { if (error.name !== 'AbortError') setTextFailed(true) })
    return () => controller.abort()
  }, [record.id])
  return { texts, textFailed }
}
