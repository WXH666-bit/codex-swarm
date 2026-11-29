// Mask code while preserving newlines and indices into the original message.
export function prose(text) {
  let fence = 0;
  const lines = text.split('\n').map(line => {
    const marker = /^ {0,3}(\x60{3,})(.*)$/.exec(line);
    if (fence || (marker && !marker[2].includes(String.fromCharCode(96)))) {
      if (!fence) fence = marker[1].length;
      else if (marker && marker[1].length >= fence && !marker[2].trim()) fence = 0;
      return ' '.repeat(line.length);
    }
    return line;
  });
  return lines.join('\n').replace(/(?<!\x60)(\x60+)(?!\x60)[\s\S]*?(?<!\x60)\1(?!\x60)/g,
    match => match.replace(/[^\n]/g, ' '));
}


export function tokens(visible) {
  // Blank email spans without shifting character offsets used by the browser.
  const text = visible.replace(/[a-z0-9][a-z0-9._%+'-]*@[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi,
    match => ' '.repeat(match.length));
  return text.matchAll(/(?<!@)@([a-z][a-z0-9_-]*)(?![A-Za-z0-9_-])|\[(?:done|blocked)\]|#\d+/g);
}
