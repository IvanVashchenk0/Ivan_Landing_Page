import type { ProjectDefinition } from '../../types/project'

export default {
  id: 'quickscope',
  title: 'QUICKSCOPE',
  category: 'me',
  order: 4,
  previewType: 'component',
  preview: { load: () => import('./Preview'), primaryLoad: () => import('./ProjectVideo') },
  projectPage: { loadContent: () => import('./ProjectContent') },
  experience: 'quickscope',
  media: [{ kind: 'remote', id: 'quickscope.video' }, { kind: 'local', path: 'media/projects/quickscope/poster.webp' }],
  theme: 'light',
} satisfies ProjectDefinition
