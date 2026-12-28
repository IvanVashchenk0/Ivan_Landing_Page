import { QuickscopeVideo } from './QuickscopeVideo'
import './styles.css'

export default function QuickscopePreview({ primary = false }: { primary?: boolean }) {
  return <QuickscopeVideo primary={primary} />
}
