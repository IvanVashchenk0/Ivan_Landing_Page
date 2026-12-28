import { DocumentReader } from '../../components/editorial/DocumentReader'
import { Link, useParams, useSearchParams } from 'react-router'
import { articles, recordFocusUrl, type DocumentRecord } from '../../data/editorial/index'
import { NotFound } from '../NotFound'
import '../../components/editorial/styles.css'

function Publication({ record }: { record: DocumentRecord }) {
  const [params, setParams] = useSearchParams()
  const requested = Number(params.get('page') ?? record.initialPage)
  const page = Number.isFinite(requested) ? Math.max(1, Math.min(record.pageCount, Math.trunc(requested))) : record.initialPage
  return <DocumentReader record={record} page={page} onPage={next => setParams({ page: String(next) })} />
}

export default function IvanReader() {
  const { recordId } = useParams()
  const record = articles.find(item => item.id === recordId)
  if (!record || (record.kind !== 'document' && record.kind !== 'profile')) return <NotFound />
  return <div className="ivan-reader">
    <div className={record.kind === 'profile' ? 'ivan-profile-reader' : undefined}>
      <Link className="back-link mono" to={recordFocusUrl(record.id)}>← IVAN VASHCHENKO</Link>
      {record.kind === 'document' ? <Publication key={record.id} record={record} /> : <article>
        <h1>{record.title}</h1>
        <div className="ivan-profile-body">{record.paragraphs.map((paragraph, index) => <p key={index}>{paragraph}</p>)}</div>
      </article>}
    </div>
  </div>
}
