import type { ApiConfig, ChatMessage, Citation, KnowledgeRecord, PaperTextChunk } from './types';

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
  const activeMessages=messages.filter(message=>!message.discarded);
  if (!activeMessages.length) throw new Error('没有可发送的问题');
  const {recent,memory,current}=buildConversationContext(activeMessages);
  const {block:evidenceBlock,chunks:sentEvidence}=buildEvidenceContext(evidence);
  const evidenceInstruction=evidenceBlock?'当前问题附带了从论文检索出的原文证据。只能使用其中真实存在的 [P1]、[P2] 等编号引用；没有充分依据时明确说明。':'本次请求没有论文原文证据，不得声称回答基于当前论文，也不得伪造论文引用。';
  const memoryInstruction=memory?`\n\n更早对话的压缩记忆（仅用于保持话题连续，不作为论文证据）：\n${memory}`:'';
  const system = `你是英文论文阅读助手。用简体中文回答，保留必要英文术语。区分当前论文原文、外部知识和模型推断。数学公式使用标准 LaTeX：短公式用 $...$，较长或关键公式独占一行并用 $$...$$；每个公式分隔符必须成对闭合，正文、引用编号和 Markdown 强调不得放入公式分隔符内。${evidenceInstruction}${memoryInstruction}`;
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
  const activeMessages=messages.filter(message=>!message.discarded);
  if (!activeMessages.length || !config.apiKey) return `${currentMarkdown}\n\n## 本次新增理解\n\n- 本次会话已结束，后续可在编辑模式中补充学习记录。\n`;
  const archiveStart=currentMarkdown.indexOf('\n## 完整问答记录 ·');
  const knowledge=archiveStart===-1?currentMarkdown:currentMarkdown.slice(0,archiveStart);
  const archivedTranscripts=archiveStart===-1?'':currentMarkdown.slice(archiveStart).trim();
  const compactConversation=activeMessages.map(m => `${m.role}: ${clip(m.content,1200)}${m.citation ? `\n用户引用：${clip(m.citation.text,800)}` : ''}${m.citations?.length ? `\n引用位置：${m.citations.map(c => `${c.sourceLabel||'引用'} ${c.section||''} ${c.page?`Page ${c.page}`:''}`).join('；')}` : ''}`).join('\n');
  const prompt = `请根据以下论文学习对话更新 Markdown 知识文档。保留人工编辑内容，不要删除已有事实；新增“本次新增理解”和“待解决问题”。完整逐字问答与引用由程序另行保存，因此不要在输出中重复对话全文。数学公式使用标准 LaTeX：短公式用 $...$，较长或关键公式独占一行并用 $$...$$；每个公式分隔符必须成对闭合，正文、引用编号和 Markdown 强调不得放入公式分隔符内。只输出完整 Markdown。\n\n现有知识摘要：\n${clip(knowledge,14000)}\n\n本次对话：\n${clip(compactConversation,12000)}`;
  const result = await askModel(config, [{ id: 'summary', role: 'user', content: prompt, createdAt: Date.now() }], false);
  const summary=result.text.replace(/^```markdown\s*|```$/g, '').trim();
  return archivedTranscripts?`${summary}\n\n${archivedTranscripts}`:summary;
}

export async function classifyKnowledgeRecords(config:ApiConfig,records:KnowledgeRecord[]):Promise<Array<{paperId:string;domain:string;keywords:string[]}>>{
  if(!config.apiKey)throw new Error('请先在侧边栏配置模型 API Key');
  if(!records.length)return [];
  const documents=records.map(record=>({
    paperId:record.paperId,
    title:record.title,
    existingDomain:record.domain,
    existingKeywords:record.keywords,
    content:clip(record.markdown.replace(/\n## 完整问答记录 ·[\s\S]*$/,''),2400),
  }));
  const prompt=`请整理以下论文知识文档的领域与关键词。先从全部论文中建立一致、精简的领域体系，含义相同的领域必须合并为同一个中文名称；含义相同或近似的关键词也使用统一写法。每篇论文只能有一个领域，领域控制在 2-8 个汉字；关键词保留 3-6 个，优先使用通行的中文或英文术语。已有分类仅供参考，可以合并或纠正。\n\n只输出 JSON 数组，不要 Markdown，不要解释。每项格式：{"paperId":"原值","domain":"领域","keywords":["关键词"]}。不得改动 paperId，也不得遗漏论文。\n\n${JSON.stringify(documents)}`;
  const result=await askModel(config,[{id:'knowledge-classification',role:'user',content:prompt,createdAt:Date.now()}],false);
  const raw=result.text.replace(/^```(?:json)?\s*/i,'').replace(/```\s*$/,'').trim();
  let parsed:unknown;
  try{parsed=JSON.parse(raw);}catch{throw new Error('模型返回的分类格式无法解析，请重试');}
  if(!Array.isArray(parsed))throw new Error('模型未返回有效的分类列表');
  const validIds=new Set(records.map(record=>record.paperId));
  const items=parsed.flatMap(item=>{
    if(!item||typeof item!=='object')return [];
    const value=item as Record<string,unknown>;
    if(typeof value.paperId!=='string'||!validIds.has(value.paperId)||typeof value.domain!=='string')return [];
    const keywords=Array.isArray(value.keywords)?value.keywords.filter((keyword):keyword is string=>typeof keyword==='string').map(keyword=>keyword.trim()).filter(Boolean).slice(0,6):[];
    return [{paperId:value.paperId,domain:value.domain.trim().slice(0,24)||'未分类',keywords:[...new Set(keywords)]}];
  });
  if(items.length!==records.length)throw new Error('模型返回的分类不完整，请重试');
  return items;
}
