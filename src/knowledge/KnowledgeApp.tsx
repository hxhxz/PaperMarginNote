import { useEffect, useRef, useState } from 'react';
import { ArrowRight, BookMarked, BookOpen, Check, ChevronLeft, Clock3, Download, FileText, ListTodo, PenLine, Search, Sparkles, Upload, WandSparkles, X } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import { loadApiConfig, loadKnowledge, loadKnowledgeRecords, makeVersion, saveKnowledge, saveKnowledgeClassifications } from '../shared/storage';
import type { KnowledgeRecord, KnowledgeVersion } from '../shared/types';
import { normalizeMathMarkdown } from '../shared/markdown';
import { classifyKnowledgeRecords } from '../shared/api';

const formatDate=(time:number)=>new Intl.DateTimeFormat('zh-CN',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'}).format(time);
const sourceLabel=(source:KnowledgeVersion['source'])=>source==='manual'?'人工编辑':source==='restore'?'版本恢复':source==='import'?'文档导入':'自动合并';
const acceptedFileTypes='.md,.markdown,.txt,text/markdown,text/plain';
const maxImportSize=2*1024*1024;

type ImportDraft={name:string;content:string};
type DiffLine={kind:'same'|'add'|'remove';text:string};

function buildLineDiff(before:string,after:string):DiffLine[]{
  const left=before.split('\n');const right=after.split('\n');
  if(left.length*right.length>1_000_000){return [{kind:'remove',text:before},{kind:'add',text:after}];}
  const table=Array.from({length:left.length+1},()=>new Uint32Array(right.length+1));
  for(let i=left.length-1;i>=0;i-=1)for(let j=right.length-1;j>=0;j-=1)table[i][j]=left[i]===right[j]?table[i+1][j+1]+1:Math.max(table[i+1][j],table[i][j+1]);
  const result:DiffLine[]=[];let i=0;let j=0;
  while(i<left.length&&j<right.length){if(left[i]===right[j]){result.push({kind:'same',text:left[i]});i+=1;j+=1;}else if(table[i+1][j]>=table[i][j+1]){result.push({kind:'remove',text:left[i++]});}else{result.push({kind:'add',text:right[j++]});}}
  while(i<left.length)result.push({kind:'remove',text:left[i++]});while(j<right.length)result.push({kind:'add',text:right[j++]});
  return result;
}

function markdownSections(markdown:string){
  const matches=[...markdown.matchAll(/^##\s+(.+)$/gm)];
  return matches.map((match,index)=>({title:match[1].trim(),start:match.index!,end:matches[index+1]?.index??markdown.length,content:markdown.slice(match.index!+match[0].length,matches[index+1]?.index??markdown.length).trim()}));
}

function mergeImportedMarkdown(current:string,imported:string,fileName:string):{markdown:string;merged:number;added:number;skipped:number}{
  let markdown=current.trim();let merged=0;let added=0;let skipped=0;
  const cleaned=imported.replace(/^#\s+.+\n+/,'').trim();
  const sections=markdownSections(cleaned);
  const source=`> 导入自：${fileName}`;
  const preamble=sections.length?cleaned.slice(0,sections[0].start).trim():'';
  const imports=sections.length?[...(preamble?[{title:'学习记录',start:0,end:sections[0].start,content:preamble}]:[]),...sections]:[{title:'学习记录',start:0,end:cleaned.length,content:cleaned}];
  for(const incoming of imports){
    if(!incoming.content.trim()){skipped+=1;continue;}
    const existing=markdownSections(markdown).find(section=>section.title.toLocaleLowerCase()===incoming.title.toLocaleLowerCase());
    const compact=incoming.content.replace(/\s+/g,' ').trim();
    if(existing&&existing.content.replace(/\s+/g,' ').includes(compact)){skipped+=1;continue;}
    const block=`${source}\n\n${incoming.content.trim()}`;
    if(existing){markdown=`${markdown.slice(0,existing.end).trimEnd()}\n\n${block}\n\n${markdown.slice(existing.end).trimStart()}`.trim();merged+=1;}
    else{markdown=`${markdown}\n\n## ${incoming.title}\n\n${block}`;added+=1;}
  }
  return {markdown:`${markdown.trim()}\n`,merged,added,skipped};
}

function VersionDiffDialog({version,base,onClose}:{version:KnowledgeVersion;base?:KnowledgeVersion;onClose:()=>void}){
  const lines=buildLineDiff(base?.markdown||'',version.markdown);const additions=lines.filter(line=>line.kind==='add').length;const removals=lines.filter(line=>line.kind==='remove').length;
  return <div className="import-overlay" role="presentation" onMouseDown={event=>{if(event.target===event.currentTarget)onClose()}}><section className="diff-dialog" role="dialog" aria-modal="true" aria-labelledby="diff-title"><header><div><span className="dialog-icon"><FileText size={18}/></span><div><h2 id="diff-title">版本差异</h2><p>{base?`v${base.version} → v${version.version}`:`初始空文档 → v${version.version}`} · <strong className="diff-add-count">+{additions}</strong> <strong className="diff-remove-count">−{removals}</strong></p></div></div><button className="dialog-close" onClick={onClose} aria-label="关闭"><X size={18}/></button></header><div className="diff-legend"><span className="add">新增内容</span><span className="remove">删除内容</span><span>未修改内容</span></div><pre className="diff-content">{lines.map((line,index)=><span className={`diff-line ${line.kind}`} key={`${index}-${line.text.slice(0,12)}`}><i>{line.kind==='add'?'+':line.kind==='remove'?'−':' '}</i><code>{line.text||' '}</code></span>)}</pre><footer><button className="button primary" onClick={onClose}>完成</button></footer></section></div>;
}

const knowledgeHome=()=>location.pathname;
const knowledgeDetailUrl=(record:KnowledgeRecord)=>`${location.pathname}?${new URLSearchParams({paperId:record.paperId,title:record.title})}`;

function KnowledgeList(){
  const [records,setRecords]=useState<KnowledgeRecord[]>();
  const [query,setQuery]=useState('');
  const [domain,setDomain]=useState('全部');
  const [classifying,setClassifying]=useState(false);
  const [classifyError,setClassifyError]=useState('');
  useEffect(()=>{loadKnowledgeRecords().then(setRecords)},[]);
  if(!records)return <div className="knowledge-loading">正在整理知识文档…</div>;
  const keyword=query.trim().toLocaleLowerCase();
  const domains=['全部',...new Set(records.flatMap(record=>record.domain?[record.domain]:[]))];
  const searched=records.filter(record=>!keyword||`${record.title}\n${record.domain||''}\n${record.keywords?.join(' ')||''}\n${record.versions[0]?.summary||''}`.toLocaleLowerCase().includes(keyword));
  const unorganized=searched.filter(record=>!record.domain);
  const organized=searched.filter(record=>record.domain&&(domain==='全部'||record.domain===domain));
  const grouped=organized.reduce<Record<string,KnowledgeRecord[]>>((groups,record)=>{const key=record.domain!;(groups[key]??=[]).push(record);return groups;},{});
  const documentRow=(record:KnowledgeRecord,showKeywords=false)=>{const latest=record.versions[0];return <a className="document-row" href={knowledgeDetailUrl(record)} key={record.paperId}><span className="document-mark"><FileText size={21}/></span><span className="document-info"><strong>{record.title}</strong><small>{latest?.summary||'知识文档已创建'}</small>{showKeywords&&<span className="keyword-list">{record.keywords?.length?record.keywords.map(item=><em key={item}>{item}</em>):<em>待整理关键词</em>}</span>}</span><span className="document-meta"><span><Clock3 size={13}/>{formatDate(record.updatedAt)}</span><span>{record.versions.length} 个版本</span></span><span className="document-open">查看记录<ArrowRight size={16}/></span></a>};
  const shelfCard=(name:string,items:KnowledgeRecord[])=>{const keywords=[...new Set(items.flatMap(item=>item.keywords||[]))].slice(0,5);const latest=Math.max(...items.map(item=>item.updatedAt));return <button className="shelf-card" key={name} onClick={()=>setDomain(name)}><span className="shelf-cover"><BookMarked size={22}/><strong>{name.slice(0,2)}</strong><i/><i/><i/></span><span className="shelf-card-body"><span className="shelf-card-head"><strong>{name}</strong><ArrowRight size={16}/></span><small>{items.length} 篇论文 · 更新于 {formatDate(latest)}</small><span className="shelf-keywords">{keywords.length?keywords.map(item=><em key={item}>{item}</em>):<em>暂无关键词</em>}</span></span></button>};
  async function organize(){if(!records)return;setClassifying(true);setClassifyError('');try{const config=await loadApiConfig();const result=await classifyKnowledgeRecords(config,records);setRecords(await saveKnowledgeClassifications(result));setDomain('全部');}catch(error){setClassifyError((error as Error).message);}finally{setClassifying(false);}}
  return <div className="library-shell"><header className="library-top"><a className="library-brand" href={knowledgeHome()}><span><BookOpen size={20}/></span><div><strong>知识文档</strong><small>Knowledge Library</small></div></a><nav aria-label="知识文档导航"><a className="active" href={knowledgeHome()}>全部文档</a></nav></header><main className="library-main"><section className="library-heading"><div><span className="eyebrow">学习资料库</span><h1>所有知识文档</h1><p>未整理文档保留在列表中，整理完成后自动归入领域书架。</p></div><div className="library-actions"><button className="button" onClick={organize} disabled={classifying||records.length===0}><WandSparkles size={16}/>{classifying?'正在整理…':'智能整理'}</button><div className="library-count"><strong>{records.length}</strong><span>篇论文</span></div></div></section>{classifyError&&<div className="classify-error">{classifyError}</div>}{records.length>0&&<><div className="library-tools"><label className="library-search"><Search size={17}/><input value={query} onChange={event=>setQuery(event.target.value)} placeholder="搜索标题、领域或关键词…"/></label><span>“智能整理”仅在点击时调用已配置模型</span></div>{domains.length>1&&<div className="domain-tabs" aria-label="按领域筛选">{domains.map(item=><button className={domain===item?'active':''} key={item} onClick={()=>setDomain(item)}>{item}<span>{item==='全部'?records.filter(record=>record.domain).length:records.filter(record=>record.domain===item).length}</span></button>)}</div>}</>}{records.length===0?<section className="library-empty"><span><FileText size={26}/></span><h2>还没有知识文档</h2><p>完成一次论文学习后，生成的记录会自动出现在这里。</p></section>:searched.length===0||(domain!=='全部'&&organized.length===0)?<section className="library-empty compact"><h2>没有匹配的文档</h2><p>换一个关键词或领域试试。</p></section>:<div className="library-sections">{domain==='全部'&&unorganized.length>0&&<section className="unorganized-section"><header><span><ListTodo size={18}/></span><div><h2>待整理</h2><p>尚未归类的论文按列表保留，可直接查看或使用智能整理。</p></div><strong>{unorganized.length} 篇</strong></header><div className="document-list">{unorganized.map(record=>documentRow(record))}</div></section>}{organized.length>0&&<section className="bookshelf-section"><header><span><BookMarked size={18}/></span><div><h2>{domain==='全部'?'领域书架':domain}</h2><p>{domain==='全部'?'点击领域模块，进入对应论文书架。':'该领域已整理收录的学习文档。'}</p></div>{domain!=='全部'&&<button className="shelf-back" onClick={()=>setDomain('全部')}><ChevronLeft size={15}/>返回全部书架</button>}</header>{domain==='全部'?<div className="shelf-grid">{Object.entries(grouped).map(([group,items])=>shelfCard(group,items))}</div>:<div className="shelf-detail"><div className="document-list">{organized.map(record=>documentRow(record,true))}</div></div>}</section>}</div>}</main></div>;
}

function KnowledgeDetail({paperId,paperTitle}:{paperId:string;paperTitle:string}){
  const [record,setRecord]=useState<KnowledgeRecord>();const [selected,setSelected]=useState<KnowledgeVersion>();const [editing,setEditing]=useState(false);const [draft,setDraft]=useState('');const [saved,setSaved]=useState(true);const [importOpen,setImportOpen]=useState(false);const [importDraft,setImportDraft]=useState<ImportDraft>();const [importError,setImportError]=useState('');const [dragging,setDragging]=useState(false);const [diffVersion,setDiffVersion]=useState<KnowledgeVersion>();const fileInputRef=useRef<HTMLInputElement>(null);
  useEffect(()=>{loadKnowledge(paperId,paperTitle).then(r=>{setRecord(r);setDraft(r.markdown);setSelected(r.versions[0]);})},[paperId,paperTitle]);
  useEffect(()=>{if(!record||!editing||saved)return;const timer=setTimeout(async()=>{const updated={...record,markdown:draft,updatedAt:Date.now()};setRecord(updated);await saveKnowledge(updated);setSaved(true)},700);return()=>clearTimeout(timer)},[draft,editing,record,saved]);
  if(!record)return <div className="knowledge-loading">正在打开知识文档…</div>;
  const currentRecord=record;
  const currentVersion=currentRecord.versions[0];
  const displayedVersion=editing?currentVersion:selected;
  const displayedMarkdown=editing?draft:(displayedVersion?.markdown??record.markdown);
  const renderedMarkdown=normalizeMathMarkdown(displayedMarkdown);
  const isViewingCurrent=!selected||selected.id===currentVersion?.id;
  const diffBase=diffVersion?currentRecord.versions[currentRecord.versions.findIndex(version=>version.id===diffVersion.id)+1]:undefined;
  async function commitEdit(){if(!record)return;const updated=makeVersion(record,draft,'人工编辑：更新知识文档','manual');setRecord(updated);setSelected(updated.versions[0]);setEditing(false);setSaved(true);await saveKnowledge(updated);}
  async function restore(version:KnowledgeVersion){if(!record)return;const updated=makeVersion(record,version.markdown,`恢复自 v${version.version}`,'restore');setRecord(updated);setDraft(updated.markdown);setSelected(updated.versions[0]);await saveKnowledge(updated);}
  async function deleteVersion(version:KnowledgeVersion){if(!record||!window.confirm(`确定删除 v${version.version} 学习记录吗？此操作无法撤销。`))return;const versions=record.versions.filter(item=>item.id!==version.id);const latest=versions[0];const updated={...record,versions,markdown:latest?.markdown??record.markdown,updatedAt:latest?.createdAt??Date.now()};setRecord(updated);setDraft(updated.markdown);setSelected(latest);await saveKnowledge(updated);}
  function startEditing(){setSelected(currentVersion);setDraft(currentRecord.markdown);setEditing(true);}
  function openImport(){setImportDraft(undefined);setImportError('');setDragging(false);setImportOpen(true);}
  function closeImport(){setImportOpen(false);setImportDraft(undefined);setImportError('');setDragging(false);}
  async function readImportFile(file?:File){
    if(!file)return;
    setImportError('');
    const extension=file.name.split('.').pop()?.toLowerCase();
    if(!['md','markdown','txt'].includes(extension||'')){setImportDraft(undefined);setImportError('请选择 Markdown（.md）或纯文本（.txt）文档。');return;}
    if(file.size>maxImportSize){setImportDraft(undefined);setImportError('文档不能超过 2 MB。');return;}
    try{const content=(await file.text()).trim();if(!content)throw new Error('文档内容为空。');setImportDraft({name:file.name,content});}
    catch(error){setImportDraft(undefined);setImportError((error as Error).message||'无法读取此文档。');}
  }
  async function confirmImport(){
    if(!record||!importDraft)return;
    const result=mergeImportedMarkdown(record.markdown,importDraft.content,importDraft.name);
    const summary=`合并导入：${importDraft.name}（归并 ${result.merged} 个章节，新增 ${result.added} 个章节${result.skipped?`，跳过 ${result.skipped} 个重复章节`:''}）`;
    const updated=makeVersion(record,result.markdown,summary,'import');
    setRecord(updated);setDraft(updated.markdown);setSelected(updated.versions[0]);setSaved(true);closeImport();await saveKnowledge(updated);
  }
  function download(){const blob=new Blob([displayedMarkdown],{type:'text/markdown;charset=utf-8'});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=`${currentRecord.title.replace(/[^\w\u4e00-\u9fa5-]+/g,'-')}${displayedVersion?`-v${displayedVersion.version}`:''}.md`;a.click();URL.revokeObjectURL(url);}
  return <div className="knowledge-shell"><header className="knowledge-top"><div className="crumb"><a href={knowledgeHome()}>知识文档</a><span>/</span><span>{record.title}</span></div><div className="top-actions"><span className="saved-pill"><Check size={16}/>{saved?'已自动保存':'保存中'}</span><button className="button" onClick={openImport} disabled={editing}><Upload size={16}/>上传导入</button><button className="button edit" onClick={()=>editing?commitEdit():startEditing()}><PenLine size={16}/>{editing?'完成':'编辑'}</button><button className="button primary" onClick={download}><Download size={16}/>下载 .md</button></div></header><aside className="history"><h2>版本历史</h2>{record.versions.length===0&&<button className="version active"><strong>v1 · 当前</strong><span>初始知识文档</span></button>}{record.versions.map((v,index)=><button key={v.id} className={`version ${selected?.id===v.id?'active':''}`} onClick={()=>{if(!editing)setSelected(v)}}><strong>v{v.version}{index===0?' · 当前':''}</strong><span>{formatDate(v.createdAt)} · {sourceLabel(v.source)}</span></button>)}<div className="history-actions"><button className="button" disabled={!selected||editing} onClick={()=>selected&&setDiffVersion(selected)}>查看差异</button><button className="button" disabled={!selected||isViewingCurrent||editing} onClick={()=>selected&&restore(selected)}>恢复版本</button><button className="button danger" disabled={!selected||editing} onClick={()=>selected&&deleteVersion(selected)}>删除版本</button></div></aside><main className="document-pane">{displayedVersion&&<section className="update-card"><div><Sparkles size={17}/><strong>{isViewingCurrent?'本次更新':`历史版本 v${displayedVersion.version}`}</strong></div><span>{formatDate(displayedVersion.createdAt)} · {sourceLabel(displayedVersion.source)}</span><hr/><p>{displayedVersion.summary}</p></section>}{editing?<textarea className="markdown-editor" value={draft} onChange={e=>{setDraft(e.target.value);setSaved(false)}}/>:<article className="markdown-body"><ReactMarkdown remarkPlugins={[remarkGfm,remarkMath]} rehypePlugins={[rehypeKatex]} components={{a:({node:_,...props})=><a {...props} target="_blank" rel="noreferrer"/>}}>{renderedMarkdown}</ReactMarkdown><section className="protected"><span>{isViewingCurrent?'人工编辑 · 已保护':`只读历史版本 · v${displayedVersion?.version}`}</span><strong>{isViewingCurrent?'人工补充内容不会被模型静默删除。':'恢复此版本会创建一个新的版本，不会覆盖现有历史。'}</strong></section></article>}</main>{importOpen&&<div className="import-overlay" role="presentation" onMouseDown={e=>{if(e.target===e.currentTarget)closeImport()}}><section className="import-dialog" role="dialog" aria-modal="true" aria-labelledby="import-title"><header><div><span className="dialog-icon"><Upload size={18}/></span><div><h2 id="import-title">导入学习记录</h2><p>将按 Markdown 章节归并同名内容、去除重复，并创建可恢复版本。</p></div></div><button className="dialog-close" onClick={closeImport} aria-label="关闭"><X size={18}/></button></header><input ref={fileInputRef} className="file-input" type="file" accept={acceptedFileTypes} onChange={e=>readImportFile(e.target.files?.[0])}/><button type="button" className={`drop-zone ${dragging?'dragging':''}`} onClick={()=>fileInputRef.current?.click()} onDragOver={e=>{e.preventDefault();setDragging(true)}} onDragLeave={()=>setDragging(false)} onDrop={e=>{e.preventDefault();setDragging(false);readImportFile(e.dataTransfer.files[0])}}><span className="drop-icon"><FileText size={24}/></span>{importDraft?<><strong>{importDraft.name}</strong><small>{new Blob([importDraft.content]).size<1024?`${new Blob([importDraft.content]).size} B`:`${(new Blob([importDraft.content]).size/1024).toFixed(1)} KB`} · 点击重新选择</small></>:<><strong>拖拽文档到这里，或点击选择</strong><small>支持 .md、.markdown、.txt，最大 2 MB</small></>}</button>{importError&&<p className="import-error">{importError}</p>}{importDraft&&<div className="import-preview"><div><strong>合并前预览</strong><span>{importDraft.content.length} 字符</span></div><pre>{importDraft.content.slice(0,1200)}{importDraft.content.length>1200?'\n…':''}</pre></div>}<footer><button className="button" onClick={closeImport}>取消</button><button className="button primary" disabled={!importDraft} onClick={confirmImport}><Upload size={16}/>合并导入</button></footer></section></div>}{diffVersion&&<VersionDiffDialog version={diffVersion} base={diffBase} onClose={()=>setDiffVersion(undefined)}/>}</div>;
}

export function KnowledgeApp(){
  const params=new URLSearchParams(location.search);
  const paperId=params.get('paperId');
  return paperId?<KnowledgeDetail paperId={paperId} paperTitle={params.get('title')||'未命名论文'}/>:<KnowledgeList/>;
}
