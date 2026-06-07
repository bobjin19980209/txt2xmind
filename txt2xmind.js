#!/usr/bin/env node

/**
 * txt2xmind — 将层级文本转换为 .xmind 思维导图文件
 *
 * 用法:
 *   node txt2xmind.js 输入.txt -o 输出.xmind -c 结构类型
 *   node txt2xmind.js 输入.txt -o 输出.xmind -i        # 交互模式
 *
 * 结构类型支持:
 *   mindmap   思维导图（放射状）
 *   logic     逻辑图（向右展开，默认）
 *   tree      树状图
 *   org       组织结构图
 *   timeline  时间线
 *   fishbone  鱼骨图
 */

const { Workbook, Zipper } = require('xmind');
const fs = require('fs');
const path = require('path');
const readline = require('readline');

// ─── 结构类型定义 ──────────────────────────────────────────────

const STRUCTURES = {
  mindmap:  { name: '思维导图',   desc: '放射状布局，发散思维',       cls: 'org.xmind.ui.mindmap' },
  logic:    { name: '逻辑图',     desc: '向右展开，适合理顺流程',     cls: 'org.xmind.ui.logic.right' },
  tree:     { name: '树状图',     desc: '树形结构，层级清晰',         cls: 'org.xmind.ui.tree.right' },
  org:      { name: '组织图',     desc: '自上而下，适合组织架构',     cls: 'org.xmind.ui.org.down' },
  timeline: { name: '时间线',     desc: '水平展开，适合时间顺序',     cls: 'org.xmind.ui.timeline.horizontal' },
  fishbone: { name: '鱼骨图',     desc: '因果分析',                   cls: 'org.xmind.ui.fishbone.right' },
};
const STRUCTURE_ALIASES = { mind: 'mindmap', tree2: 'tree', 组织图: 'org', 时间线: 'timeline', 鱼骨: 'fishbone' };

// ─── UUID ───────────────────────────────────────────────────────

function uid() {
  return 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

// ─── CLI 参数解析 ───────────────────────────────────────────────

function parseArgs() {
  const args = process.argv.slice(2);
  let inputFile = null, outputFile = null, sheetTitle = '思维导图', centralTitle = null;
  let structureKey = null, interactive = false;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '-o' || args[i] === '--output')       outputFile = args[++i];
    else if (args[i] === '-t' || args[i] === '--title')   sheetTitle = args[++i];
    else if (args[i] === '-s' || args[i] === '--subject') centralTitle = args[++i];
    else if (args[i] === '-c' || args[i] === '--chart' || args[i] === '--structure') {
      structureKey = args[++i].toLowerCase();
    }
    else if (args[i] === '-i' || args[i] === '--interactive') interactive = true;
    else if (args[i] === '-h' || args[i] === '--help')    { printHelp(); process.exit(0); }
    else if (args[i] === '-v' || args[i] === '--version') { console.log('txt2xmind v1.1.0'); process.exit(0); }
    else if (!args[i].startsWith('-')) inputFile = args[i];
  }

  return { inputFile, outputFile, sheetTitle, centralTitle, structureKey, interactive };
}

function printHelp() {
  const structs = Object.entries(STRUCTURES).map(([k, v]) => `    ${k.padEnd(10)} ${v.name.padEnd(8)} ${v.desc}`).join('\n');
  console.log(`

  txt2xmind — 将文本转换为 .xmind 思维导图

  用法:
    node txt2xmind.js <输入文件> -o 输出.xmind [选项]
    node txt2xmind.js < 输入.txt -o 输出.xmind [选项]

  选项:
    -o, --output <文件>    输出 .xmind 文件路径
    -t, --title <标题>     画布标题（默认: "思维导图"）
    -s, --subject <主题>   中心主题文本
    -c, --chart <类型>     指定结构类型（见下方）
    -i, --interactive      交互模式（推荐+确认结构）
    -h, --help             显示帮助

  结构类型:
${structs}

  输入格式（自动检测）:
    # 中心主题              Markdown 模式
    ## 分支1                标题定义层级
    - 要点

    <纯文本>                缩进模式
    \t分支1                 Tab/空格控制层级

    - 中心主题              列表模式
        - 分支1             缩进表示层级
`);
}

// ─── 解析器 ─────────────────────────────────────────────────────

function readInput(inputFile) {
  if (inputFile) return fs.readFileSync(inputFile, 'utf-8');
  if (process.stdin.isTTY) return null;
  try {
    const bufs = [];
    const buf = Buffer.alloc(65536);
    let bytes;
    while ((bytes = fs.readSync(0, buf, 0, 65536, null)) > 0) bufs.push(buf.slice(0, bytes));
    return Buffer.concat(bufs).toString('utf-8');
  } catch { return null; }
}

function parseText(text, defaultCentral) {
  const lines = text.split('\n');
  const nonEmpty = lines.filter(l => l.trim().length > 0);
  if (nonEmpty.length === 0) return { title: defaultCentral || '中心主题', children: [] };

  const first = nonEmpty[0].trim();
  if (first.startsWith('#')) return parseMarkdown(nonEmpty, defaultCentral);
  if (/^[-*]/.test(first))    return parseList(nonEmpty, defaultCentral);
  return parseIndent(lines, defaultCentral);
}

function parseMarkdown(lines, defaultCentral) {
  const first = lines[0].trim();
  const h1Match = first.match(/^#\s+(.+)/);
  const root = {
    title: h1Match ? h1Match[1] : (defaultCentral || first.replace(/^#+\s*/, '')),
    children: []
  };
  const stack = [{ node: root, depth: 1 }];

  for (let i = 1; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const hMatch = trimmed.match(/^(#{1,6})\s+(.+)/);

    if (hMatch) {
      const depth = hMatch[1].length;
      const title = hMatch[2];
      const node = { title, children: [] };
      while (stack.length > 1 && stack[stack.length - 1].depth >= depth) stack.pop();
      stack[stack.length - 1].node.children.push(node);
      stack.push({ node, depth });
    } else {
      const indent = raw.match(/^\s*/)[0].length;
      const title = trimmed.replace(/^[-*\d]+\.?\s*/, '').trim();
      if (!title) continue;
      const node = { title, children: [] };
      while (stack.length > 0 && stack[stack.length - 1].indent !== undefined) {
        if (stack[stack.length - 1].indent >= indent) stack.pop();
        else break;
      }
      if (stack.length === 0) {
        root.children.push(node);
        stack.push({ node, depth: 2, indent });
      } else {
        stack[stack.length - 1].node.children.push(node);
        stack.push({ node, depth: stack[stack.length - 1].depth + 1, indent });
      }
    }
  }
  return root;
}

function parseIndent(lines, defaultCentral) {
  const nonEmpty = lines.filter(l => l.trim().length > 0);
  const first = nonEmpty[0];
  const root = { title: defaultCentral || first.trim().replace(/^[-*\d]+\.?\s*/, ''), children: [] };
  const stack = [{ node: root, level: -1 }];
  for (let i = 1; i < nonEmpty.length; i++) {
    const raw = nonEmpty[i];
    const indent = raw.match(/^\s*/)[0].length;
    const title = raw.trim().replace(/^[-*\d]+\.?\s*/, '').trim();
    if (!title) continue;
    const node = { title, children: [] };
    while (stack.length > 1 && stack[stack.length - 1].level >= indent) stack.pop();
    stack[stack.length - 1].node.children.push(node);
    stack.push({ node, level: indent });
  }
  return root;
}

function parseList(lines, defaultCentral) {
  const first = lines[0].trim().replace(/^[-*]\s*/, '');
  const root = { title: defaultCentral || first, children: [] };
  const stack = [{ node: root, level: -1 }];
  for (let i = 1; i < lines.length; i++) {
    const raw = lines[i];
    const indent = raw.match(/^\s*/)[0].length;
    const title = raw.trim().replace(/^[-*\d]+\.?\s*/, '').trim();
    if (!title) continue;
    const node = { title, children: [] };
    while (stack.length > 1 && stack[stack.length - 1].level >= indent) stack.pop();
    stack[stack.length - 1].node.children.push(node);
    stack.push({ node, level: indent });
  }
  return root;
}

// ─── 结构分析推荐 ───────────────────────────────────────────────

function analyzeStructure(root) {
  // 统计树的特征
  let maxDepth = 0;
  let totalNodes = 1;
  let branchCountAtDepth = { 0: 1 };
  let leafCount = 0;

  function walk(node, depth) {
    totalNodes++;
    maxDepth = Math.max(maxDepth, depth);
    branchCountAtDepth[depth] = (branchCountAtDepth[depth] || 0) + 1;
    if (!node.children || node.children.length === 0) {
      leafCount++;
    } else {
      for (const c of node.children) walk(c, depth + 1);
    }
  }

  if (root.children) for (const c of root.children) walk(c, 1);

  // 根据特征推荐结构
  const avgBranching = totalNodes / Math.max(1, Object.keys(branchCountAtDepth).length);

  let recommendations = [];

  if (maxDepth <= 2 && (root.children?.length || 0) >= 3) {
    // 浅而宽 → 思维导图
    recommendations.push({ key: 'mindmap', score: 95, reason: '层次浅、分支多，适合发散式思维导图' });
    recommendations.push({ key: 'logic', score: 80, reason: '也适合逻辑图' });
  } else if (maxDepth >= 4) {
    // 深层次 → 树状图或逻辑图
    recommendations.push({ key: 'tree', score: 90, reason: '层次深（' + maxDepth + '层），树状图清晰展示层级' });
    recommendations.push({ key: 'logic', score: 85, reason: '逻辑图适合展现嵌套关系' });
  } else if (maxDepth === 3) {
    // 中等深度
    recommendations.push({ key: 'logic', score: 90, reason: '中等层级，逻辑图平衡清晰' });
    recommendations.push({ key: 'mindmap', score: 80, reason: '也可用思维导图发散' });
  } else {
    recommendations.push({ key: 'logic', score: 90, reason: '默认推荐逻辑图' });
  }

  // 根据内容关键词调整
  const titleWords = root.title + ' ' + (root.children?.map(c => c.title).join(' ') || '');
  if (/时间|阶段|步骤|流程|过程|发展/.test(titleWords)) {
    recommendations.push({ key: 'timeline', score: 75, reason: '内容含时间/流程关键词，适合时间线' });
  }
  if (/组织|部门|团队|架构|结构/.test(titleWords)) {
    recommendations.push({ key: 'org', score: 75, reason: '含组织/架构相关词，可考虑组织图' });
  }
  if (/原因|分析|因果|问题|解决/.test(titleWords)) {
    recommendations.push({ key: 'fishbone', score: 70, reason: '含因果/分析相关词，可考虑鱼骨图' });
  }

  recommendations.sort((a, b) => b.score - a.score);

  return {
    maxDepth,
    totalNodes,
    branchCount: root.children?.length || 0,
    leafCount,
    recommendations
  };
}

// ─── 交互选择 ───────────────────────────────────────────────────

async function promptStructure(analysis) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

  console.log('\n  📊 内容分析结果:');
  console.log(`     中心主题: "${analysis.title}"`);
  console.log(`     总节点数: ${analysis.totalNodes}`);
  console.log(`     最大深度: ${analysis.maxDepth}`);
  console.log(`     主分支数: ${analysis.branchCount}`);
  console.log(`     叶子节点: ${analysis.leafCount}`);
  console.log(`\n  💡 推荐结构排序:`);

  const top = analysis.recommendations.slice(0, 5);
  const options = [];

  top.forEach((r, i) => {
    const label = `${STRUCTURES[r.key].name} (${STRUCTURES[r.key].desc})`;
    console.log(`     ${i + 1}. ${label} [推荐度 ${r.score}%]`);
    console.log(`        → ${r.reason}`);
    options.push({ index: i + 1, key: r.key, label });
  });

  // 显示所有可用结构
  console.log(`\n  📋 所有可用结构:`);
  const allKeys = Object.keys(STRUCTURES);
  options.forEach((o, i) => {
    // already printed above
  });
  // Print remaining options
  top.forEach((r, i) => {
    const idx = allKeys.indexOf(r.key);
    if (idx >= 0) allKeys.splice(idx, 1);
  });
  let optNum = top.length + 1;
  allKeys.forEach(k => {
    const s = STRUCTURES[k];
    console.log(`     ${optNum}. ${s.name} (${s.desc})`);
    options.push({ index: optNum, key: k, label: `${s.name} (${s.desc})` });
    optNum++;
  });

  return new Promise((resolve) => {
    rl.question(`\n  请输入编号选择结构 [默认: 1]: `, (answer) => {
      rl.close();
      const num = parseInt(answer.trim(), 10);
      const selected = options.find(o => o.index === num);
      if (selected) {
        console.log(`  ✅ 已选择: ${selected.label}\n`);
        resolve(selected.key);
      } else {
        console.log(`  ✅ 已选择默认: ${options[0].label}\n`);
        resolve(options[0].key);
      }
    });
  });
}

// ─── XMind 生成 ─────────────────────────────────────────────────

function generateTopicData(node) {
  const topic = { id: uid(), title: node.title };
  if (node.children && node.children.length > 0) {
    topic.children = { attached: node.children.map(child => generateTopicData(child)) };
  }
  return topic;
}

async function generateXMind(rootNode, sheetTitle, outputPath, structureClass) {
  const wb = new Workbook();
  const sheet = wb.createSheet(sheetTitle, '');
  sheet.replaceRootTopic(generateTopicData(rootNode));

  // 设置结构类型
  if (structureClass) {
    const rootTopic = sheet.getRootTopic();
    if (rootTopic && typeof rootTopic.changeStructureClass === 'function') {
      rootTopic.changeStructureClass(structureClass);
    }
  }

  const outDir = path.dirname(outputPath) || '.';
  const baseName = path.basename(outputPath, '.xmind');
  const zipper = new Zipper({ path: outDir, workbook: wb, filename: baseName });
  return zipper.save();
}

function countNodes(node) {
  let c = 1;
  if (node.children) for (const ch of node.children) c += countNodes(ch);
  return c;
}

// ─── Y/N 确认 ───────────────────────────────────────────────────

async function confirmGeneration(rootNode, structureKey, analysis) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const s = STRUCTURES[structureKey];

  console.log(`\n  📋 生成预览:`);
  console.log(`     中心主题: "${rootNode.title}"`);
  console.log(`     总节点数: ${analysis.totalNodes}`);
  console.log(`     结构类型: ${s.name} (${s.desc})`);

  return new Promise((resolve) => {
    rl.question(`\n  确认生成? [Y/n]: `, (answer) => {
      rl.close();
      const a = answer.trim().toLowerCase();
      resolve(a === '' || a === 'y' || a === 'yes');
    });
  });
}

// ─── 主流程 ─────────────────────────────────────────────────────

async function main() {
  const { inputFile, outputFile, sheetTitle, centralTitle, structureKey: cliStructureKey, interactive: cliInteractive } = parseArgs();

  const input = readInput(inputFile);
  if (!input || !input.trim()) {
    console.error('\n  ❌ 错误: 未提供输入内容。使用 -h 查看帮助。\n');
    process.exit(1);
  }

  // 解析文本
  const rootNode = parseText(input, centralTitle);

  // 分析结构
  const analysis = analyzeStructure(rootNode);
  analysis.title = rootNode.title;

  // 确定输出路径
  let outPath = outputFile;
  if (!outPath) {
    if (inputFile) {
      const parsed = path.parse(inputFile);
      outPath = path.join(parsed.dir, parsed.name + '.xmind');
    } else {
      outPath = 'output.xmind';
    }
  }

  // 确定结构类型
  let finalStructureKey = cliStructureKey || 'logic';
  let confirmed = false;

  if (cliStructureKey) {
    // 用户通过 -c 显式指定
    const resolved = STRUCTURE_ALIASES[cliStructureKey] || cliStructureKey;
    if (!STRUCTURES[resolved]) {
      console.error(`\n  ❌ 不支持的结构类型 "${cliStructureKey}"。使用 -h 查看可用类型。\n`);
      process.exit(1);
    }
    finalStructureKey = resolved;
    confirmed = true;
  } else if (cliInteractive || process.stdout.isTTY) {
    // 推荐 + 交互选择
    finalStructureKey = await promptStructure(analysis);
    // 确认
    confirmed = await confirmGeneration(rootNode, finalStructureKey, analysis);
    if (!confirmed) {
      console.log('\n  ⏹ 已取消生成。\n');
      process.exit(0);
    }
  } else {
    // 非交互模式，使用默认【逻辑图】
    finalStructureKey = 'logic';
    confirmed = true;
  }

  const outDir = path.dirname(outPath) || '.';
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

  try {
    const status = await generateXMind(rootNode, sheetTitle, outPath, STRUCTURES[finalStructureKey].cls);
    if (status) {
      const total = countNodes(rootNode);
      console.log(`\n  ✅ 思维导图已生成: ${path.resolve(outPath)}`);
      console.log(`     中心主题: "${rootNode.title}"`);
      console.log(`     主分支: ${rootNode.children.length}`);
      console.log(`     总节点数: ${total}`);
      console.log(`     结构类型: ${STRUCTURES[finalStructureKey].name}\n`);
    } else {
      console.error('\n  ❌ 保存失败\n');
      process.exit(1);
    }
  } catch (err) {
    console.error('\n  ❌ 生成失败:', err.message, '\n');
    process.exit(1);
  }
}

main();
