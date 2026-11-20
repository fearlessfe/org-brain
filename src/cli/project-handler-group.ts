import type { HandlerGroup } from './handler-group-manifest'

export const PROJECT_HANDLER_GROUP: HandlerGroup = {
  name: 'project',
  keys: [
    'project execute',
    'project worker',
    'project list',
    'project setups',
    'project setup-existing-folder',
    'project setup-clone',
    'project setup-create',
    'project setup-update',
    'project setup-delete'
  ],
  load: async () => (await import('./handlers/project.js')).PROJECT_HANDLERS
}
