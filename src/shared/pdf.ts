import * as pdfjs from 'pdfjs-dist';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import workerSrc from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { PaperContext } from './paper';
import type { ParsedPaper, PaperSection, PaperTextChunk } from './types';
import { getParsedPaper, putParsedPaper } from './pdfStore';

pdfjs.GlobalWorkerOptions.workerSrc = workerSrc;

const INDEX_VERSION = 5;
const NAMED_SECTION_PATTERN = /^(?:(\d+(?:\.\d+)*)[.)]?\s+)?(abstract|introduction|related work|background|method(?:ology)?|approach|experiments?|evaluation|results?|discussion|conclusion|limitations?|references|appendix)(?:\s*[:.\-–—].*)?$/i;
const NUMBERED_SECTION_PATTERN = /^(\d+(?:\.\d+)*)[.)]?\s+(.{2,120})$/;
const APPENDIX_SECTION_PATTERN = /^appendix\s+([a-z])(?:\.(\d+(?:\.\d+)*))?(?:[.)]|\s*[:.\-–—])?\s*(.*)$/i;
const APPENDIX_SUBSECTION_PATTERN = /^([a-z]\.\d+(?:\.\d+)*)[.)]?\s+(.{2,120})$/i;

export function resolvePdfUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const nested = parsed.searchParams.get('file');
    return nested || url;
  } catch {
    return url;
  }
}

function normalizeText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

type SectionHeading = { number?: string; title: string };

function sectionId(number: string | undefined, title: string): string {
  return `${number || 'unnumbered'}-${title.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-').replace(/^-|-$/g, '')}`;
}

function detectLetteredAppendixHeading(value: string): SectionHeading | undefined {
  const match = normalizeText(value).match(/^([a-z])[.)]?\s+(.{2,120})$/i);
  if (!match) return undefined;
  const title = match[2].replace(/[.\s]+$/, '');
  const words = title.split(/\s+/);
  if (words.length > 14 || /[?!;:]$/.test(title) || /^[a-z]/.test(title)) return undefined;
  const number = match[1].toUpperCase();
  return { number, title: `Appendix ${number}: ${title}` };
}

function detectSectionHeading(value: string, allowLetteredAppendix = false): SectionHeading | undefined {
  const text = normalizeText(value).replace(/[\u00ad]/g, '');
  if (!text || text.length > 140) return undefined;
  const appendix = text.match(APPENDIX_SECTION_PATTERN);
  if (appendix) {
    const number = `${appendix[1].toUpperCase()}${appendix[2] ? `.${appendix[2]}` : ''}`;
    const suffix = appendix[3].replace(/^[\s:.\-–—]+|[.\s]+$/g, '');
    return { number, title: suffix ? `Appendix ${number}: ${suffix}` : `Appendix ${number}` };
  }
  const appendixSubsection = text.match(APPENDIX_SUBSECTION_PATTERN);
  if (appendixSubsection) {
    return { number: appendixSubsection[1].toUpperCase(), title: appendixSubsection[2].replace(/[.\s]+$/, '') };
  }
  if (allowLetteredAppendix) {
    const letteredAppendix = detectLetteredAppendixHeading(text);
    if (letteredAppendix) return letteredAppendix;
  }
  const named = text.match(NAMED_SECTION_PATTERN);
  if (named) return { number: named[1], title: named[2] };
  const numbered = text.match(NUMBERED_SECTION_PATTERN);
  if (!numbered) return undefined;
  const title = numbered[2].replace(/[.\s]+$/, '');
  const words = title.split(/\s+/);
  if (words.length > 14 || /[?!;:]$/.test(title) || /^[a-z]/.test(title)) return undefined;
  return { number: numbered[1], title };
}

function makeSection(heading: SectionHeading, page?: number): PaperSection {
  return { id: sectionId(heading.number, heading.title), title: heading.title, number: heading.number, page };
}

function sectionLabel(section?: PaperSection): string | undefined {
  return section ? `${section.number ? `${section.number} ` : ''}${section.title}` : undefined;
}

type PdfOutlineNode = {
  title: string;
  dest?: string | unknown[] | null;
  items?: PdfOutlineNode[];
};

function detectOutlineHeading(value: string): SectionHeading {
  const detected = detectSectionHeading(value);
  if (detected) return detected;
  const lettered = detectLetteredAppendixHeading(value);
  if (lettered) return lettered;
  return { title: normalizeText(value) };
}

async function outlineSections(document: PDFDocumentProxy): Promise<PaperSection[]> {
  const outline = await document.getOutline().catch(() => null);
  if (!outline?.length) return [];
  const sections: PaperSection[] = [];

  const visit = async (nodes: PdfOutlineNode[]) => {
    for (const node of nodes) {
      const title = normalizeText(node.title || '');
      let destination = node.dest;
      if (typeof destination === 'string') destination = await document.getDestination(destination).catch(() => null);
      let page: number | undefined;
      if (Array.isArray(destination) && destination[0]) {
        const pageRef = destination[0] as Parameters<PDFDocumentProxy['getPageIndex']>[0];
        page = await document.getPageIndex(pageRef).then(index => index + 1).catch(() => undefined);
      }
      if (title && page) {
        const heading = detectOutlineHeading(title);
        const section = makeSection(heading, page);
        if (!sections.some(item => item.id === section.id && item.page === section.page)) sections.push(section);
      }
      if (node.items?.length) await visit(node.items);
    }
  };

  await visit(outline);
  return sections;
}

function splitText(paperId: string, locator: string, text: string, section?: PaperSection, page?: number): PaperTextChunk[] {
  const normalized = normalizeText(text);
  const size = 1600;
  const overlap = 180;
  const chunks: PaperTextChunk[] = [];
  for (let start = 0, index = 0; start < normalized.length; index += 1) {
    const hardEnd = Math.min(start + size, normalized.length);
    let end = hardEnd;
    if (hardEnd < normalized.length) {
      const window = normalized.slice(start + Math.floor(size * 0.65), hardEnd);
      const sentenceBreaks = [...window.matchAll(/[.!?。！？;；]\s+/g)];
      const lastSentence = sentenceBreaks.at(-1);
      if (lastSentence?.index !== undefined) end = start + Math.floor(size * 0.65) + lastSentence.index + lastSentence[0].length;
      else {
        const lastSpace = window.lastIndexOf(' ');
        if (lastSpace > 0) end = start + Math.floor(size * 0.65) + lastSpace + 1;
      }
    }
    chunks.push({ id: `${paperId}-${locator}-c${index}`, paperId, page, section: sectionLabel(section), sectionId: section?.id, sectionNumber: section?.number, text: normalized.slice(start, end) });
    if (end === normalized.length) break;
    start = Math.max(start + 1, end - overlap);
  }
  return chunks;
}

function isPdf(bytes: Uint8Array): boolean {
  return new TextDecoder('ascii').decode(bytes.subarray(0, 5)) === '%PDF-';
}

function looksLikeHtml(contentType: string, text: string): boolean {
  return contentType.includes('text/html') || /^\s*(?:<!doctype\s+html|<html[\s>])/i.test(text);
}

async function parsePdf(context: PaperContext, bytes: Uint8Array): Promise<ParsedPaper> {
  const document = await pdfjs.getDocument({ data: bytes }).promise;
  const chunks: PaperTextChunk[] = [];
  const sections: PaperSection[] = await outlineSections(document);
  let currentSection: PaperSection | undefined;
  let appendixZone = false;

  for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
    const outlineSection = sections.filter(section => section.page === pageNumber).at(-1);
    if (outlineSection) currentSection = outlineSection;
    const page = await document.getPage(pageNumber);
    const content = await page.getTextContent();
    const lines: string[] = [];
    let line = '';
    for (const item of content.items) {
      if (!('str' in item)) continue;
      line += `${line ? ' ' : ''}${item.str}`;
      if ('hasEOL' in item && item.hasEOL) {
        if (normalizeText(line)) lines.push(normalizeText(line));
        line = '';
      }
    }
    if (normalizeText(line)) lines.push(normalizeText(line));

    let block: string[] = [];
    const flush = () => {
      if (!block.length) return;
      chunks.push(...splitText(context.id, `p${pageNumber}-b${chunks.length}`, block.join(' '), currentSection, pageNumber));
      block = [];
    };
    for (const pageLine of lines) {
      const heading = detectSectionHeading(pageLine, appendixZone);
      if (heading) {
        flush();
        currentSection = makeSection(heading, pageNumber);
        if (heading.title.toLowerCase() === 'references' || /^[A-Z](?:\.|$)/.test(heading.number || '')) appendixZone = true;
        if (!sections.some(section => section.id === currentSection?.id)) sections.push(currentSection);
      } else {
        block.push(pageLine);
      }
    }
    flush();
  }

  if (!chunks.length) throw new Error('PDF 没有可提取文字，可能是扫描版文档');
  const metadata = await document.getMetadata().catch(() => undefined);
  const metadataTitle = metadata && 'info' in metadata && typeof metadata.info === 'object' && metadata.info && 'Title' in metadata.info ? String(metadata.info.Title || '') : '';
  return { paperId: context.id, url: context.url, title: metadataTitle.trim() || context.title, pageCount: document.numPages, sourceType: 'pdf', indexVersion: INDEX_VERSION, sections, chunks, parsedAt: Date.now() };
}

function parseHtml(context: PaperContext, html: string): ParsedPaper {
  const document = new DOMParser().parseFromString(html, 'text/html');
  const root = document.querySelector('article, .ltx_document, main') || document.body;
  root.querySelectorAll('script, style, noscript, nav, header, footer, form, button, svg, canvas').forEach(element => element.remove());

  const title = document.querySelector('meta[name="citation_title"]')?.getAttribute('content')?.trim()
    || root.querySelector('h1')?.textContent?.trim()
    || document.title.trim()
    || context.title;
  const chunks: PaperTextChunk[] = [];
  const sections: PaperSection[] = [];
  let currentSection: PaperSection | undefined;
  let blockIndex = 0;
  let appendixZone = false;

  root.querySelectorAll('h1, h2, h3, h4, h5, h6, p, blockquote, pre, figcaption, table').forEach(element => {
    if (element.parentElement?.closest('blockquote, pre, figcaption, table')) return;
    const text = normalizeText(element.textContent || '');
    if (!text) return;
    if (/^H[1-6]$/.test(element.tagName)) {
      const heading = detectSectionHeading(text, appendixZone) || { title: text };
      currentSection = makeSection(heading);
      if (heading.title.toLowerCase() === 'references' || /^[A-Z](?:\.|$)/.test(heading.number || '')) appendixZone = true;
      if (!sections.some(section => section.id === currentSection?.id)) sections.push(currentSection);
      return;
    }
    chunks.push(...splitText(context.id, `h${blockIndex}`, text, currentSection));
    blockIndex += 1;
  });

  if (!chunks.length) throw new Error('HTML 页面中没有可提取的论文正文');
  return { paperId: context.id, url: context.url, title, pageCount: 0, sourceType: 'html', indexVersion: INDEX_VERSION, sections, chunks, parsedAt: Date.now() };
}

async function readPaperSource(sourceUrl: string): Promise<{ bytes: Uint8Array; contentType: string }> {
  if (new URL(sourceUrl).protocol === 'file:') {
    if (!await chrome.extension.isAllowedFileSchemeAccess()) {
      throw new Error('请在 Chrome 扩展程序详情页开启“允许访问文件网址”，然后重新打开论文侧边栏。');
    }
    return new Promise((resolve, reject) => {
      const request = new XMLHttpRequest();
      request.open('GET', sourceUrl);
      request.responseType = 'arraybuffer';
      request.onload = () => {
        if (request.response instanceof ArrayBuffer) {
          resolve({ bytes: new Uint8Array(request.response), contentType: (request.getResponseHeader('Content-Type') || '').toLowerCase() });
        } else reject(new Error('未能读取本地论文内容。'));
      };
      request.onerror = () => reject(new Error('无法读取本地论文，请确认文件仍在原位置且可读取。'));
      request.send();
    });
  }
  const response = await fetch(sourceUrl);
  if (!response.ok) throw new Error(`论文下载失败（HTTP ${response.status}）`);
  return {
    bytes: new Uint8Array(await response.arrayBuffer()),
    contentType: (response.headers.get('content-type') || '').toLowerCase()
  };
}

export async function parsePaper(context: PaperContext): Promise<ParsedPaper> {
  const cached = await getParsedPaper(context.id);
  if (cached?.url === context.url && cached.indexVersion === INDEX_VERSION && cached.chunks.length) return cached;

  const sourceUrl = resolvePdfUrl(context.url);
  if (!/^(https?:|file:)/i.test(sourceUrl)) throw new Error('当前标签不是可获取的论文地址');
  const { bytes, contentType } = await readPaperSource(sourceUrl);
  let paper: ParsedPaper;
  if (isPdf(bytes)) {
    paper = await parsePdf(context, bytes);
  } else {
    const html = new TextDecoder().decode(bytes);
    if (!looksLikeHtml(contentType, html)) throw new Error(`暂不支持此论文格式${contentType ? `（${contentType.split(';')[0]}）` : ''}`);
    paper = parseHtml(context, html);
  }
  await putParsedPaper(paper);
  return paper;
}

function terms(query: string): string[] {
  return [...new Set((query.toLowerCase().match(/[a-z][a-z0-9-]{2,}|[\u4e00-\u9fa5]{2,}/g) || []))];
}

function requestedAppendixNumber(query: string): string | undefined {
  const match = query.match(/(?:附录|appendix)\s*([a-z])(?:\.(\d+(?:\.\d+)*))?/i);
  return match ? `${match[1].toUpperCase()}${match[2] ? `.${match[2]}` : ''}` : undefined;
}

function appendixTextRange(chunks: PaperTextChunk[], requested: string): Set<number> {
  const indexes = new Set<number>();
  const appendixHeading = /^appendix\s+([a-z])(?:\.\d+)*(?:\b|[.:])/i;
  const root = requested.split('.')[0];
  const starts = chunks.flatMap((chunk, index) => {
    const heading = chunk.text.match(appendixHeading);
    return heading?.[1].toUpperCase() === root ? [index] : [];
  });
  const start = starts.at(-1);
  if (start === undefined) return indexes;
  for (let index = start; index < chunks.length; index += 1) {
    const heading = chunks[index].text.match(appendixHeading);
    if (index > start && heading && heading[1].toUpperCase() !== root) break;
    indexes.add(index);
  }
  return indexes;
}

export function retrieveEvidence(paper: ParsedPaper, query: string, selection?: string, limit = 8): PaperTextChunk[] {
  const queryTerms = terms(query);
  const normalizedQuery = query.toLowerCase();
  const requestedAppendix = requestedAppendixNumber(query);
  const numberMatch = normalizedQuery.match(/(?:section|chapter|第)\s*(\d+(?:\.\d+)*)(?:\s*(?:节|章))?/i)
    || normalizedQuery.match(/\b(\d+(?:\.\d+)*)\s*(?:节|章)\b/)
    || normalizedQuery.match(/\b(\d+(?:\.\d+)+)\b/);
  const requestedNumber = numberMatch?.[1];
  const requestedSectionIds = new Set((paper.sections || []).filter(section => {
    if (requestedAppendix && (section.number?.toUpperCase() === requestedAppendix || section.number?.toUpperCase().startsWith(`${requestedAppendix}.`))) return true;
    if (requestedNumber && section.number === requestedNumber) return true;
    const title = section.title.toLowerCase();
    return title.length >= 3 && normalizedQuery.includes(title);
  }).map(section => section.id));
  const appendixFallbackIndexes = requestedAppendix && !requestedSectionIds.size
    ? appendixTextRange(paper.chunks, requestedAppendix)
    : new Set<number>();
  const namedRequest = ['introduction','abstract','related work','background','methodology','method','approach','experiment','evaluation','results','discussion','conclusion','limitations','references']
    .find(name => normalizedQuery.includes(name));
  const normalizedSelection = selection ? normalizeText(selection).toLowerCase().slice(0, 160) : '';
  const ranked = paper.chunks.map((chunk, index) => {
    const haystack = chunk.text.toLowerCase();
    let score = queryTerms.reduce((sum, term) => sum + (haystack.includes(term) ? Math.min(4, haystack.split(term).length - 1) : 0), 0);
    if (requestedSectionIds.has(chunk.sectionId || '')) score += 60;
    if (requestedAppendix && (chunk.sectionNumber?.toUpperCase() === requestedAppendix || chunk.sectionNumber?.toUpperCase().startsWith(`${requestedAppendix}.`))) score += 80;
    if (appendixFallbackIndexes.has(index)) score += 60;
    if (requestedNumber && chunk.sectionNumber === requestedNumber) score += 60;
    if (namedRequest && chunk.section?.toLowerCase().includes(namedRequest)) score += 40;
    if (normalizedSelection && haystack.includes(normalizedSelection)) score += 30;
    if (index < 3) score += 0.25;
    return { chunk, score, index };
  }).sort((a,b) => b.score - a.score);
  const selectedIndexes:number[]=[];
  for(const item of ranked){
    if(selectedIndexes.length>=limit)break;
    if(!selectedIndexes.includes(item.index))selectedIndexes.push(item.index);
    if(item.score>=30){
      for(const adjacent of [item.index-1,item.index+1]){
        if(adjacent>=0&&adjacent<paper.chunks.length&&!selectedIndexes.includes(adjacent)&&selectedIndexes.length<limit)selectedIndexes.push(adjacent);
      }
    }
  }
  return selectedIndexes.map(index=>paper.chunks[index]);
}
