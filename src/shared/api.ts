import type { ApiConfig, ChatMessage, Citation, PaperTextChunk } from './types';

const trimSlash = (value: string) => value.replace(/\/+$/, '');
const MAX_EVIDENCE_CHARS = 10_000;
const MAX_RECENT_HISTORY_CHARS = 8_000;
const MAX_MEMORY_CHARS = 2_500;
const MAX_RECENT_MESSAGES = 10;
const MAX_MESSAGE_CHARS = 3_000;
const MAX_CURRENT_CITATION_CHARS = 4_000;

type ModelMessage = { role: 'user' | 'assistant'; content: string };

function clip(value: string, limit: number): string {
  if (value.length <= limit) return value;
  return `${value.slice(0, limit)}\n[内容已按上下文预算截断]`;
}

function messageContent(message: ChatMessage): string {
  return message.citation ? `引用原文：${message.citation.text}\n\n${message.content}` : message.content;
}

function currentMessageContent(message: ChatMessage): string {
  return message.citation?`引用原文：${clip(message.citation.text,MAX_CURRENT_CITATION_CHARS)}\n\n${message.content}`:message.content;
}

function buildConversationContext(messages: ChatMessage[]): { recent: ModelMessage[]; memory: string; current: ChatMessage } {
  const current = messages.at(-1)!;
  const previous = messages.slice(0, -1);
  const recent: ModelMessage[] = [];
  let recentChars = 0;
  let splitAt = previous.length;
  for (let index = previous.length - 1; index >= 0 && recent.length < MAX_RECENT_MESSAGES; index -= 1) {
    const content = clip(messageContent(previous[index]),MAX_MESSAGE_CHARS);
    if (recent.length && recentChars + content.length > MAX_RECENT_HISTORY_CHARS) break;
    recent.unshift({ role: previous[index].role, content });
    recentChars += content.length;
    splitAt = index;
  }
  const older = previous.slice(0, splitAt);
  const memory = clip(older.map(message => {
    const label = message.role === 'user' ? '用户曾问' : '助手曾答';
    return `- ${label}：${clip(message.content.replace(/\s+/g, ' '), message.role === 'user' ? 260 : 420)}`;
  }).join('\n'), MAX_MEMORY_CHARS);
  return { recent, memory, current };
}

function buildEvidenceContext(evidence: PaperTextChunk[]): { block: string; chunks: PaperTextChunk[] } {
  let used = 0;
  const blocks:string[]=[];
  const chunks:PaperTextChunk[]=[];
  for(let index=0;index<evidence.length;index+=1){
    const chunk=evidence[index];
    const header=`[P${index+1}] Section: ${chunk.section || '未识别章节'}${chunk.page ? `; Page: ${chunk.page}` : ''}`;
    const remaining=MAX_EVIDENCE_CHARS-used-header.length-2;
    if(remaining<=200)break;
    const text=clip(chunk.text,remaining);
    blocks.push(`${header}\n${text}`);
    chunks.push({...chunk,text});
    used+=header.length+text.length+2;
  }
  return {block:blocks.join('\n\n'),chunks};
}

async function apiError(response: Response, fallback: string): Promise<Error> {
  const raw = await response.text();
  let detail = '';
  try {
    const data = JSON.parse(raw);
    detail = data.error?.message || data.message || '';
  } catch {
    detail = raw.trim();
  }
  const message = detail || `${fallback}（HTTP ${response.status}）`;
  return new Error(message.length > 240 ? `${message.slice(0, 240)}…` : message);
}

export async function testConnection(config: ApiConfig): Promise<void> {
  if (!config.apiKey.trim()) throw new Error('请输入 API Key');
  if (!config.baseUrl.trim()) throw new Error('请输入 Base URL');
  const response = await fetch(`${trimSlash(config.baseUrl.trim())}/models`, {
    headers: { Authorization: `Bearer ${config.apiKey.trim()}`, Accept: 'application/json' },
  });
  if (!response.ok) throw await apiError(response, '连接失败');
}

function validatedCitations(text: string, evidence: PaperTextChunk[]): Citation[] {
  const ids = [...new Set([...text.matchAll(/\[P(\d+)\]/g)].map(match => Number(match[1]) - 1))];
  return ids.filter(index => evidence[index]).map(index => ({
    id: evidence[index].id,
    sourceLabel: `P${index + 1}`,
    text: evidence[index].text,
    section: evidence[index].section,
    page: evidence[index].page,
    kind: 'paper' as const,
  }));
}

export async function askModel(config: ApiConfig, messages: ChatMessage[], external: boolean, signal?: AbortSignal, evidence: PaperTextChunk[] = []): Promise<{ text: string; citations: Citation[] }> {
  if (!config.apiKey) throw new Error('请先配置 API Key');
  if (!messages.length) throw new Error('没有可发送的问题');
  const {recent,memory,current}=buildConversationContext(messages);
  const {block:evidenceBlock,chunks:sentEvidence}=buildEvidenceContext(evidence);
  const evidenceInstruction=evidenceBlock?'当前问题附带了从论文检索出的原文证据。只能使用其中真实存在的 [P1]、[P2] 等编号引用；没有充分依据时明确说明。':'本次请求没有论文原文证据，不得声称回答基于当前论文，也不得伪造论文引用。';
  const memoryInstruction=memory?`\n\n更早对话的压缩记忆（仅用于保持话题连续，不作为论文证据）：\n${memory}`:'';
  const system = `你是英文论文阅读助手。用简体中文回答，保留必要英文术语。区分当前论文原文、外部知识和模型推断。${evidenceInstruction}${memoryInstruction}`;
  const currentContent=`${currentMessageContent(current)}${evidenceBlock?`\n\n<当前问题的论文原文证据>\n${evidenceBlock}\n</当前问题的论文原文证据>`:''}`;
  const input:ModelMessage[]=[...recent,{role:current.role,content:currentContent}];

  if (external && trimSlash(config.baseUrl) === 'https://api.openai.com/v1') {
    const response = await fetch(`${trimSlash(config.baseUrl)}/responses`, {
      method: 'POST', signal,
      headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: config.model, instructions: system, input, tools: [{ type: 'web_search' }] }),
    });
    if (!response.ok) throw await apiError(response, '请求失败');
    const data = await response.json();
    const text = data.output_text || data.output?.flatMap((o: any) => o.content || []).find((c: any) => c.type === 'output_text')?.text || '未获得回答';
    return { text, citations: validatedCitations(text, sentEvidence) };
  }

  const response = await fetch(`${trimSlash(config.baseUrl)}/chat/completions`, {
    method: 'POST', signal,
    headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: config.model, messages: [{ role: 'system', content: system }, ...input], temperature: 0.2 }),
  });
  if (!response.ok) throw await apiError(response, '请求失败');
  const data = await response.json();
  const text = data.choices?.[0]?.message?.content || '未获得回答';
  return { text, citations: validatedCitations(text, sentEvidence) };
}

export async function summarizeLearning(config: ApiConfig, messages: ChatMessage[], currentMarkdown: string): Promise<string> {
  if (!messages.length || !config.apiKey) return `${currentMarkdown}\n\n## 本次新增理解\n\n- 本次会话已结束，后续可在编辑模式中补充学习记录。\n`;
  const archiveStart=currentMarkdown.indexOf('\n## 完整问答记录 ·');
  const knowledge=archiveStart===-1?currentMarkdown:currentMarkdown.slice(0,archiveStart);
  const archivedTranscripts=archiveStart===-1?'':currentMarkdown.slice(archiveStart).trim();
  const compactConversation=messages.map(m => `${m.role}: ${clip(m.content,1200)}${m.citation ? `\n用户引用：${clip(m.citation.text,800)}` : ''}${m.citations?.length ? `\n引用位置：${m.citations.map(c => `${c.sourceLabel||'引用'} ${c.section||''} ${c.page?`Page ${c.page}`:''}`).join('；')}` : ''}`).join('\n');
  const prompt = `请根据以下论文学习对话更新 Markdown 知识文档。保留人工编辑内容，不要删除已有事实；新增“本次新增理解”和“待解决问题”。完整逐字问答与引用由程序另行保存，因此不要在输出中重复对话全文。只输出完整 Markdown。\n\n现有知识摘要：\n${clip(knowledge,14000)}\n\n本次对话：\n${clip(compactConversation,12000)}`;
  const result = await askModel(config, [{ id: 'summary', role: 'user', content: prompt, createdAt: Date.now() }], false);
  const summary=result.text.replace(/^```markdown\s*|```$/g, '').trim();
  return archivedTranscripts?`${summary}\n\n${archivedTranscripts}`:summary;
}
