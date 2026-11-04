import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, ArrowUp, CheckCircle2, CircleStop, FileText, List, RotateCcw, Search, Settings, Trash2, X } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import { askModel, summarizeLearning, testConnection } from '../shared/api';
import { defaultApiConfig, loadApiConfig, loadChat, loadKnowledge, makeVersion, saveApiConfig, saveChat, saveKnowledge, saveLearningSession } from '../shared/storage';
import type { ApiConfig, ChatMessage, Citation } from '../shared/types';
import { createPaperContext, type PaperContext } from '../shared/paper';
import { parsePaper, retrieveEvidence } from '../shared/pdf';
import type { ParsedPaper, PaperTextChunk } from '../shared/types';
import { normalizeMathMarkdown } from '../shared/markdown';

type PendingSelection = { tabId: number; text: string; action: string; pageUrl: string; tabTitle?: string; createdAt: number };

const pendingSelectionKey = (tabId:number) => `pendingSelection:${tabId}`;

const escapeMarkdown = (value:string) => value.replace(/</g, '&lt;').replace(/>/g, '&gt;');
const formatCitation = (citation:Citation, index?:number) => {
  const label=citation.sourceLabel||(`引用${index===undefined?'':index+1}`);
  const location=[citation.section,citation.page?`Page ${citation.page}`:undefined,citation.url].filter(Boolean).join(' · ');
  return `**${escapeMarkdown(label)}${location?`（${escapeMarkdown(location)}）`:''}**\n\n> ${escapeMarkdown(citation.text).replace(/\n/g,'\n> ')}`;
};
function appendFullSession(markdown:string, messages:ChatMessage[], endedAt:number):string {
  const timestamp=new Intl.DateTimeFormat('zh-CN',{dateStyle:'medium',timeStyle:'short'}).format(endedAt);
  const transcript=messages.filter(message=>!message.discarded).map((message,index)=>{
    const title=message.role==='user'?`问题 ${Math.floor(index/2)+1}`:'回答';
    const citations=[...(message.citation?[message.citation]:[]),...(message.citations||[])];
    const citationBlock=citations.length?`\n\n#### 引用原文与来源\n\n${citations.map(formatCitation).join('\n\n')}`:'';
    return `### ${title}\n\n${message.content}${citationBlock}`;
  }).join('\n\n');
  return `${markdown.trim()}\n\n## 完整问答记录 · ${timestamp}\n\n${transcript||'本次学习没有产生问答。'}\n`;
}

function Header({ onSettings, onKnowledge, onFinish, onNavigate, busy, hasMessages }: { onSettings:()=>void; onKnowledge:()=>void; onFinish:()=>void; onNavigate:()=>void; busy:boolean; hasMessages:boolean }) {
  return <header className="side-header"><h1>论文问答</h1><div className="header-actions">
    <button className="icon-button" title="对话导航" aria-label="对话导航" onClick={onNavigate} disabled={!hasMessages}><List size={16}/></button>
    <button className="icon-button" title="模型 API 配置" aria-label="模型 API 配置" onClick={onSettings}><Settings size={16}/></button>
    <button className="icon-button" title="打开本文知识文档" aria-label="打开本文知识文档" onClick={onKnowledge}><FileText size={16}/></button>
    <button className="icon-button primary" title="结束本次学习" aria-label="结束本次学习" onClick={onFinish} disabled={busy}><CircleStop size={16}/></button>
  </div></header>;
}

function CitationAttachment({ citation, onRemove }: { citation:Citation; onRemove:()=>void }) {
  return <div className="attachment"><div className="attachment-head"><strong>引用论文原文</strong><button aria-label="移除引用" onClick={onRemove}><X size={15}/></button></div><p>{citation.text}</p><small>{citation.section || '待确认章节'}{citation.page ? ` · Page ${citation.page}` : ''}</small></div>;
}

function Conversation({ messages, onToggleDiscard }: { messages:ChatMessage[]; onToggleDiscard:(assistantId:string)=>void }) {
  const [expandedSource,setExpandedSource]=useState<string>();
  if (!messages.length) return <div className="empty-chat"><div className="empty-mark"><FileText size={20}/></div><h2>基于论文原文开始提问</h2><p>在论文中选中文字并右键“引用内容并提问”，或直接输入你的问题。</p></div>;
  return <div className="conversation">{messages.map(m => m.role === 'user' ? <article id={`message-${m.id}`} className={`message user ${m.discarded?'discarded':''}`} key={m.id}>{m.discarded&&<span className="discard-label">本轮已丢弃</span>}{m.citation && <><span className="citation-label">引用原文</span><blockquote>{m.citation.text}</blockquote></>}<p>{m.content}</p></article> : <article id={`message-${m.id}`} className={`message assistant ${m.discarded?'discarded':''}`} key={m.id}><div className="message-meta"><span className={`evidence-chip ${m.evidenceKind||'model'}`}>{m.evidenceKind==='paper'?'论文证据':m.evidenceKind==='external'?'外部知识':'模型回答'}</span><button className="discard-action" onClick={()=>onToggleDiscard(m.id)} title={m.discarded?'恢复本轮问答':'丢弃本轮问答'}>{m.discarded?<><RotateCcw size={13}/>恢复</>:<><Trash2 size={13}/>丢弃</>}</button></div><div className="markdown-answer"><ReactMarkdown remarkPlugins={[remarkGfm,remarkMath]} rehypePlugins={[rehypeKatex]} components={{a:({node:_,...props})=><a {...props} target="_blank" rel="noreferrer"/>}}>{normalizeMathMarkdown(m.content)}</ReactMarkdown></div>{m.citations?.map((source,index)=>{const key=source.id||`${m.id}-${index}`;return <div className="source-item" key={key}><button className="source-row" onClick={()=>setExpandedSource(expandedSource===key?undefined:key)}>[{source.sourceLabel||`P${index+1}`}] {source.section || '原文片段'}{source.page ? ` · Page ${source.page}` : ''}<ArrowRight size={15}/></button>{expandedSource===key&&<blockquote className="source-excerpt">{source.text}</blockquote>}</div>})}</article>)}</div>;
}

function ConversationNav({ messages, onClose, onSelect }: { messages:ChatMessage[]; onClose:()=>void; onSelect:(messageId:string)=>void }) {
  const turns=messages.filter(message=>message.role==='user');
  return <aside className="conversation-nav" aria-label="本次对话导航"><div className="conversation-nav-head"><strong>本次对话</strong><button onClick={onClose} aria-label="关闭对话导航"><X size={15}/></button></div><div className="conversation-nav-list">{turns.map((message,index)=><button key={message.id} className={message.discarded?'discarded':''} onClick={()=>onSelect(message.id)}><span>{index+1}</span><span><strong>{message.content.replace(/\s+/g,' ').slice(0,54)||'未命名问题'}</strong><small>{message.discarded?'已丢弃':'问题与回答'}</small></span></button>)}</div></aside>;
}

function ChatView({ onSettings }: { onSettings:()=>void }) {
  const [messages,setMessages]=useState<ChatMessage[]>([]); const [citation,setCitation]=useState<Citation>();
  const [question,setQuestion]=useState(''); const [external,setExternal]=useState(false); const [loading,setLoading]=useState(false); const [finishing,setFinishing]=useState(false); const [navOpen,setNavOpen]=useState(false);
  const [paper,setPaper]=useState<PaperContext>(()=>createPaperContext('unknown-paper'));
  const [parsedPaper,setParsedPaper]=useState<ParsedPaper>(); const [parseStatus,setParseStatus]=useState<'loading'|'ready'|'error'>('loading'); const [parseMessage,setParseMessage]=useState('正在读取当前论文…');
  const abortRef=useRef<AbortController>();
  const composingRef=useRef(false);
  const activePaperIdRef=useRef('');
  const activeTabIdRef=useRef<number>();
  const activationRef=useRef(0);
  const finishSessionIdRef=useRef<string>();
  async function activatePaper(context:PaperContext){
    if(context.id===activePaperIdRef.current)return;
    activePaperIdRef.current=context.id;
    const activation=++activationRef.current;
    abortRef.current?.abort();
    setLoading(false);setNavOpen(false);setCitation(undefined);setQuestion('');setPaper(context);setParsedPaper(undefined);setParseStatus('loading');setParseMessage('正在读取当前论文…');
    const savedMessages=await loadChat(context.id);
    if(activation!==activationRef.current)return;
    setMessages(savedMessages);
    try{const parsed=await parsePaper(context);if(activation!==activationRef.current)return;setParsedPaper(parsed);setPaper({...context,title:parsed.title});setParseStatus('ready');setParseMessage(parsed.sourceType==='html'?'已读取 HTML 全文，可基于原文问答':`已读取 ${parsed.pageCount} 页，可基于原文问答`);}catch(error){if(activation!==activationRef.current)return;setParseStatus('error');setParseMessage((error as Error).message);}
  }
  async function activateTab(tab:chrome.tabs.Tab){if(!tab.id)return;activeTabIdRef.current=tab.id;await activatePaper(createPaperContext(tab.url||'unknown-pdf',tab.title||''));if(activeTabIdRef.current!==tab.id)return;const key=pendingSelectionKey(tab.id);const pending=await chrome.storage?.session?.get(key);if(pending?.[key])applySelection(pending[key]);}
  useEffect(()=>{chrome.tabs.query({active:true,currentWindow:true}).then(([tab])=>{if(tab)activateTab(tab);});
    const selectionListener=(changes:Record<string,chrome.storage.StorageChange>,area:string)=>{if(area!=='session')return;for(const [key,change] of Object.entries(changes)){if(key.startsWith('pendingSelection:')&&change.newValue&&(change.newValue as PendingSelection).tabId===activeTabIdRef.current)applySelection(change.newValue as PendingSelection);}};
    const activatedListener=({tabId,windowId}:chrome.tabs.TabActiveInfo)=>{chrome.windows.getCurrent().then(window=>{if(window.id===windowId)chrome.tabs.get(tabId).then(activateTab);});};
    const updatedListener=(tabId:number,changeInfo:chrome.tabs.TabChangeInfo,tab:chrome.tabs.Tab)=>{if(tabId===activeTabIdRef.current&&(changeInfo.url||changeInfo.title))activateTab(tab);};
    chrome.storage?.onChanged?.addListener(selectionListener);chrome.tabs.onActivated.addListener(activatedListener);chrome.tabs.onUpdated.addListener(updatedListener);
    return()=>{chrome.storage?.onChanged?.removeListener(selectionListener);chrome.tabs.onActivated.removeListener(activatedListener);chrome.tabs.onUpdated.removeListener(updatedListener);};
  },[]);
  function applySelection(value:PendingSelection){const context=createPaperContext(value.pageUrl||'unknown-pdf',value.tabTitle||'');if(context.id!==activePaperIdRef.current)activatePaper(context);setCitation({text:value.text,kind:'paper'}); if(value.action==='translate')setQuestion('请翻译这段内容，并解释它在当前语境中的含义。'); if(value.action==='explain')setQuestion('请解释这段内容的概念、推理过程和作用。'); chrome.storage?.session?.remove(pendingSelectionKey(value.tabId));}
  async function toggleDiscard(assistantId:string){const assistantIndex=messages.findIndex(message=>message.id===assistantId&&message.role==='assistant');if(assistantIndex<0)return;const discarded=!messages[assistantIndex].discarded;const userIndex=assistantIndex>0&&messages[assistantIndex-1].role==='user'?assistantIndex-1:-1;const updated=messages.map((message,index)=>index===assistantIndex||index===userIndex?{...message,discarded}:message);setMessages(updated);await saveChat(paper.id,updated);}
  function navigateToMessage(messageId:string){document.getElementById(`message-${messageId}`)?.scrollIntoView({behavior:'smooth',block:'start'});setNavOpen(false);}
  async function send(){const text=question.trim();if(!text||loading)return;const originalCitation=citation;const user:ChatMessage={id:crypto.randomUUID(),role:'user',content:text,citation:originalCitation,createdAt:Date.now()};const next=[...messages,user];setMessages(next);setQuestion('');setCitation(undefined);setLoading(true);abortRef.current=new AbortController();try{await saveChat(paper.id,next);const config=await loadApiConfig();let evidence:PaperTextChunk[]=parsedPaper?retrieveEvidence(parsedPaper,text,originalCitation?.text):[];if(!evidence.length&&originalCitation)evidence=[{id:`${paper.id}-selection-${user.id}`,paperId:paper.id,page:0,text:originalCitation.text}];const result=await askModel(config,next,external,abortRef.current.signal,evidence);const evidenceKind=result.citations.length?'paper':external?'external':'model';const assistant:ChatMessage={id:crypto.randomUUID(),role:'assistant',content:result.text,citations:result.citations,evidenceKind,createdAt:Date.now()};const done=[...next,assistant];setMessages(done);await saveChat(paper.id,done);}catch(error){if((error as Error).name!=='AbortError'){const failed:ChatMessage={id:crypto.randomUUID(),role:'assistant',content:`无法生成回答：${(error as Error).message}`,evidenceKind:'model',createdAt:Date.now()};const done=[...next,failed];setMessages(done);await saveChat(paper.id,done);}}finally{setLoading(false);}}
  async function finish(){
    setFinishing(true);
    const endedAt=Date.now();
    const sessionId=finishSessionIdRef.current||(finishSessionIdRef.current=crypto.randomUUID());
    try{
      const snapshot=structuredClone(messages.filter(message=>!message.discarded));
      await saveLearningSession({id:sessionId,paperId:paper.id,paperTitle:paper.title,messages:snapshot,startedAt:snapshot[0]?.createdAt??endedAt,endedAt});
      const [config,record]=await Promise.all([loadApiConfig(),loadKnowledge(paper.id,paper.title)]);
      const summary=await summarizeLearning(config,snapshot,record.markdown);
      const markdown=appendFullSession(summary,snapshot,endedAt);
      await saveKnowledge(makeVersion(record,markdown,'合并本次学习：已保存完整问答与全部引用','auto'));
      await saveChat(paper.id,[]);
      setMessages([]);setNavOpen(false);
      finishSessionIdRef.current=undefined;
      chrome.runtime?.sendMessage({type:'OPEN_KNOWLEDGE',paperId:paper.id,title:paper.title});
    }finally{setFinishing(false);}
  }
  function openKnowledge(){chrome.runtime?.sendMessage({type:'OPEN_KNOWLEDGE',paperId:paper.id,title:paper.title});}
  return <div className="side-shell"><Header onSettings={onSettings} onKnowledge={openKnowledge} onFinish={finish} onNavigate={()=>setNavOpen(open=>!open)} busy={finishing} hasMessages={messages.some(message=>message.role==='user')}/>{navOpen&&<ConversationNav messages={messages} onClose={()=>setNavOpen(false)} onSelect={navigateToMessage}/>}<main className="chat-body"><Conversation messages={messages} onToggleDiscard={toggleDiscard}/></main><div className={`paper-status ${parseStatus}`}>{parseMessage}</div><section className={`composer-wrap ${citation?'with-citation':'compact'}`}><div className="composer">{citation&&<CitationAttachment citation={citation} onRemove={()=>setCitation(undefined)}/>}<textarea value={question} onChange={e=>setQuestion(e.target.value)} placeholder={citation?'基于这段原文提问…':'输入论文问题…'} onCompositionStart={()=>{composingRef.current=true}} onCompositionEnd={()=>{composingRef.current=false}} onKeyDown={e=>{const composing=composingRef.current||e.nativeEvent.isComposing||e.nativeEvent.keyCode===229;if(e.key==='Enter'&&!e.shiftKey&&!composing){e.preventDefault();send();}}}/><div className="composer-divider"/><div className="composer-tools"><span className="mode active">论文优先</span><button className={`mode ${external?'active':''}`} onClick={()=>setExternal(v=>!v)}><Search size={14}/>外部知识</button>{loading?<button className="send" onClick={()=>abortRef.current?.abort()}><CircleStop size={16}/></button>:<button className="send" onClick={send} disabled={!question.trim()}><ArrowUp size={17}/></button>}</div></div></section>{finishing&&<div className="busy-layer">正在整理本次学习并创建版本…</div>}</div>;
}

function SettingsView({ onBack }: { onBack:()=>void }) {
  const [config,setConfig]=useState<ApiConfig>(defaultApiConfig); const [status,setStatus]=useState<'idle'|'testing'|'success'|'error'>('idle'); const [message,setMessage]=useState('');
  useEffect(()=>{loadApiConfig().then(setConfig)},[]); const field=(key:keyof ApiConfig)=>(e:React.ChangeEvent<HTMLInputElement>)=>setConfig({...config,[key]:e.target.value});
  async function ensurePermission(){if(!chrome.permissions)return true;const origin=`${new URL(config.baseUrl).origin}/*`;const has=await chrome.permissions.contains({origins:[origin]});return has||chrome.permissions.request({origins:[origin]});}
  async function test(){setStatus('testing');try{if(!await ensurePermission())throw new Error('未授予模型接口访问权限');await testConnection(config);setStatus('success');setMessage('接口可访问 · 模型服务已响应');}catch(e){setStatus('error');setMessage((e as Error).message);}}
  async function save(){try{if(!await ensurePermission())throw new Error('未授予模型接口访问权限');await saveApiConfig(config);if(status==='success')setMessage('配置已保存 · 模型服务已响应');}catch(e){setStatus('error');setMessage((e as Error).message);}}
  return <div className="settings-view"><header className="settings-header"><button className="icon-button" onClick={onBack} aria-label="返回"><ArrowLeft size={17}/></button><h1>模型 API 配置</h1></header><main><section className="privacy"><strong>密钥仅保存在当前浏览器</strong><span>不会写入论文、对话或知识文档。</span></section><label>服务类型<input value="OpenAI / 兼容接口" disabled/></label><label>Base URL<input value={config.baseUrl} onChange={field('baseUrl')}/></label><label>API Key<input type="password" value={config.apiKey} onChange={field('apiKey')} placeholder="sk-…"/></label><label>模型名称<input value={config.model} onChange={field('model')}/></label>{status!=='idle'&&<section className={`connection ${status}`}><CheckCircle2 size={18}/><strong>{status==='testing'?'正在测试':status==='error'?'连接失败':'连接成功'}</strong><span>{message||'正在验证模型接口'}</span></section>}<div className="settings-actions"><button className="button" onClick={test} disabled={status==='testing'}>测试连接</button><button className="button primary" onClick={save}>保存配置</button></div><p className="permission-note">读取本地 PDF 前，还需要在 Chrome 扩展详情中开启“允许访问文件网址”。</p></main></div>;
}

export function SidebarApp(){const [view,setView]=useState<'chat'|'settings'>('chat');return <><div className={view==='chat'?'':'view-hidden'}><ChatView onSettings={()=>setView('settings')}/></div>{view==='settings'&&<SettingsView onBack={()=>setView('chat')}/>}</>;}
