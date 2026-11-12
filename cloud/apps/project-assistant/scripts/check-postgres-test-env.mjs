const databaseUrl = process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL
if (!databaseUrl) {
  process.stderr.write('not-executed: PROJECT_ASSISTANT_TEST_DATABASE_URL is required\n')
  process.exitCode = 1
} else {
  try {
    const url = new URL(databaseUrl)
    if (!url.pathname.startsWith('/project_assistant_p02_')) throw new Error('not isolated')
  } catch {
    process.stderr.write('not-executed: an isolated project_assistant_p02_ database is required\n')
    process.exitCode = 1
  }
}
