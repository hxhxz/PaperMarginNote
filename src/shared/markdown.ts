function mathBoundary(value: string): number {
  const withoutText = value.replace(/\\text\{[^}]*\}/g, match => ' '.repeat(match.length));
  const candidates = [
    withoutText.search(/[\u3400-\u9fff]/),
    withoutText.search(/\[P\d/i),
    withoutText.indexOf('**'),
  ].filter(index => index >= 0);
  const prose = withoutText.search(/[,，。;；]\s*[A-Za-z]{3,}(?=[\s\u3400-\u9fff])/);
  if (prose >= 0) candidates.push(prose);
  return candidates.length ? Math.min(...candidates) : -1;
}

function repairInlineMath(line: string): string {
  if (!line.includes('$') || line.trim().startsWith('$$')) return line;
  let result = line;
  let cursor = 0;
  while (cursor < result.length) {
    const open = result.indexOf('$', cursor);
    if (open < 0 || result[open + 1] === '$' || result[open - 1] === '$') break;
    const close = result.indexOf('$', open + 1);
    if (close < 0) {
      const tail = result.slice(open + 1);
      const boundary = mathBoundary(tail);
      const position = boundary >= 0 ? open + 1 + boundary : result.length;
      result = `${result.slice(0, position).trimEnd()}$${result.slice(position)}`;
      break;
    }
    const content = result.slice(open + 1, close);
    const boundary = mathBoundary(content);
    if (boundary >= 0) {
      const position = open + 1 + boundary;
      result = `${result.slice(0, position).trimEnd()}$${result.slice(position)}`;
      cursor = position + 1;
      continue;
    }
    cursor = close + 1;
  }
  return result;
}

export function normalizeMathMarkdown(value: string): string {
  return value.split(/(```[\s\S]*?```)/g).map((segment, index) => {
    if (index % 2 === 1) return segment;
    return segment
      .replace(/\\\[([\s\S]*?)\\\]/g, (_match, formula: string) => `\n\n$$\n${formula.trim()}\n$$\n\n`)
      .replace(/\\\(([^\n]*?)\\\)/g, (_match, formula: string) => `$${formula.trim()}$`)
      .split('\n')
      .map(repairInlineMath)
      .join('\n');
  }).join('');
}
