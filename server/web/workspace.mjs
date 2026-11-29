// Compare stored paths lexically so a moved or offline project still has a history.
export function workspaceKey(path) {
  if (!path) return '';
  const windows = /^[a-z]:[\\/]|^(?:\\\\|\/\/)/i.test(path);
  let value = windows ? path.replaceAll('\\', '/').toLowerCase() : path;
  if (value.startsWith('//?/unc/')) value = '//' + value.slice(8);
  else if (value.startsWith('//?/')) value = value.slice(4);
  const prefix = value.match(/^(?:[a-z]:\/|\/\/[^/]+\/[^/]+\/?|\/)/i)?.[0] ?? '';
  const parts = [];
  for (const part of value.slice(prefix.length).split('/')) {
    if (!part || part === '.') continue;
    if (part === '..' && parts.length && parts.at(-1) !== '..') parts.pop();
    else if (part !== '..' || !prefix) parts.push(part);
  }
  if (prefix.startsWith('//')) return [prefix.replace(/\/$/, ''), ...parts].join('/');
  return prefix + parts.join('/');
}
