export function pagesBasePath(repository, configuredPath) {
  // Empty is intentional for a custom domain or username.github.io root site.
  if (configuredPath !== undefined) return configuredPath;
  const name = repository.split('/').at(-1);
  return name?.endsWith('.github.io') ? '' : `/${name}`;
}
