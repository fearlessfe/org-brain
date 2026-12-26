export function repositoryMessages(t: (key: string, fallback: string) => string) {
  return {
    account: t(
      'projectAssistant.folderAccount',
      'Sign in with the same project account on both devices.'
    ),
    unavailable: t(
      'projectAssistant.repoUpdate',
      'Connect to the paired computer and update Orca to manage repositories.'
    ),
    'invalid-url': t(
      'projectAssistant.repoInvalid',
      'Use an HTTPS or Git SSH address without credentials, query parameters or fragments.'
    ),
    'not-git': t(
      'projectAssistant.repoNotGit',
      'Choose the root of a Git repository on this computer.'
    ),
    ambiguous: t(
      'projectAssistant.repoAmbiguous',
      'Multiple copies found. Choose the local repository to link.'
    ),
    conflict: t(
      'projectAssistant.repoConflict',
      'The project or checkout changed. Refresh and choose again.'
    ),
    clone: t(
      'projectAssistant.repoCloneFailed',
      'Clone failed. Check the address and Git access on this computer, then retry.'
    ),
    access: t(
      'projectAssistant.repoAccess',
      'Cannot access the repository. Check the folder and access on this computer.'
    ),
    permission: t(
      'projectAssistant.repoPermission',
      'Cannot update project repositories. Check project permissions and service version.'
    ),
    sync: t(
      'projectAssistant.repoSync',
      'The repository was not linked. Refresh and choose the local copy again.'
    )
  }
}
