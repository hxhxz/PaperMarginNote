# PaperMarginNote

PaperMarginNote 是一款支持 PDF 与 HTML 论文页面的 Chrome 阅读辅助扩展。它通过 Side Panel 提供论文问答、选文翻译、引用追踪、外部知识检索，以及可持续维护的 Markdown 学习笔记。

## 产品预览

### 论文问答与原文引用

在 Chrome 原生 PDF 阅读器旁直接提问，并将选中的论文原文作为可追溯的引用加入对话。

![PaperMarginNote 论文问答与原文引用](images/PaperMarginNote.png)

### 知识文档与 Markdown 导出

结束学习后，将对话中的理解、结论和问题整理为支持编辑、版本恢复与下载的知识文档。

![PaperMarginNote 知识文档与 Markdown 导出](images/export-markdown.png)

### 模型 API 配置

支持 OpenAI 及 OpenAI 兼容接口，API Key 仅保存在当前浏览器中。

<p align="center">
  <img src="images/settings.png" alt="PaperMarginNote 模型 API 配置" width="420">
</p>

## 功能特性

- 在 PDF 阅读器或 HTML 论文页面旁打开约 400px 宽的论文问答侧边栏。
- 根据响应文件签名与 Content-Type 自动解析 PDF 或 HTML 论文正文。
- 建立章节标题、章节编号与起始页索引，支持按 `Introduction`、`Section 3.2` 或完整标题定向提问。
- 选中论文原文后，通过右键菜单翻译、解释或引用提问。
- 尝试将引用内容定位到对应页码和章节，并明确展示定位状态。
- 支持“论文优先”和“外部知识”两种单次提问模式。
- 每次提问按当前问题检索论文原文，将相关段落作为独立证据发送；按句子边界切块并补充相邻上下文。
- 使用有界上下文：保留当前问题和当前证据、近期原始对话，并将更早对话压缩为记忆，避免全量历史反复计费。
- 支持 OpenAI API 及 OpenAI 兼容接口，可自定义 Base URL 和模型。
- 结束一次学习前，自动保存完整问答快照以及每条回答关联的全部引用段落和定位信息。
- 将学习总结、逐条问答和引用原文合并为可恢复的 Markdown 知识文档版本。
- 支持知识文档编辑、自动保存、版本比较、恢复和 `.md` 下载。
- API Key 仅保存在本机的 `chrome.storage.local` 中。

## 下载

下载最新的可安装版本：

[PaperMarginNote-v0.1.0.zip](https://github.com/hxhxz/PaperMarginNote/raw/main/PaperMarginNote-v0.1.0.zip)

下载后解压，在 Chrome 扩展管理页面中加载解压后的目录即可，也可以按照下方步骤从源码构建。

## 安装扩展

1. 下载并解压上面的安装包。
2. 在 Chrome 地址栏打开 `chrome://extensions`。
3. 开启页面右上角的“开发者模式”。
4. 点击“加载已解压的扩展程序”。
5. 选择刚刚解压得到的 `dist` 目录。
6. 如需阅读本地 PDF，在扩展详情页开启“允许访问文件网址”。

安装完成后，点击浏览器工具栏中的 PaperMarginNote 图标即可打开 Side Panel。

## 使用方法

### 阅读与提问

1. 使用 Chrome 打开网络 PDF、本地 PDF 或 HTML 论文页面（例如 arXiv HTML）。
2. 点击扩展图标打开侧边栏。
3. 首次使用时打开设置，填写 API Base URL、API Key 和模型名称，并测试连接。
4. 在输入框中直接询问论文内容；需要网络背景资料时，可为当前问题启用“外部知识”。

### 对选中内容操作

在 PDF 中选中文字，然后打开右键菜单，可以：

- 翻译选中内容；
- 解释选中内容；
- 将原文作为引用附件加入输入框并继续提问；
- 尝试定位原文所属章节。

如果扩展无法可靠识别页码或章节，会保留原始引用，但不会生成虚假的定位信息。

### 生成知识文档

阅读结束后，点击侧边栏右上角的结束按钮。扩展会先保存本次学习的完整问答及全部引用原文，再整理理解、结论和问题，并把总结与完整记录合并到当前论文的 Markdown 知识文档中，同时创建一个可恢复的历史版本。只有上述保存成功后，当前问答界面才会被清空。

## 从源码构建

环境要求：Node.js 18 或更高版本、npm 和 Chrome 浏览器。

```bash
git clone https://github.com/hxhxz/PaperMarginNote.git
cd PaperMarginNote
npm install
npm run build
```

构建结果位于 `dist/`。按照“安装扩展”中的步骤加载该目录。

开发和类型检查命令：

```bash
npm run dev
npm run typecheck
```

## 数据与权限

- `chrome.storage.local` 用于保存 API 配置和轻量偏好。
- IndexedDB 用于保存论文解析结果、对话、引用和知识文档版本。
- 网络 PDF 的访问权限按站点申请。
- 本地 PDF 需要用户手动允许扩展访问 `file://` 地址。
- API Key 不会写入对话导出、Markdown 文档或 Git 仓库。

## 当前限制

- 暂不支持扫描版 PDF 的 OCR。
- 不提供账号、云同步和团队协作能力。
- 不替换或修改 Chrome 原生 PDF 阅读器界面。
- 受 Chrome PDF 阅读器限制，扩展无法无条件获知当前滚动到的页码。

## 技术栈

- Chrome Extension Manifest V3
- React 18、TypeScript、Vite
- PDF.js、React Markdown

## License

项目暂未声明开源许可证。若计划接受外部贡献或允许他人复用代码，建议补充合适的 `LICENSE` 文件。
