/**
 * AI 的「技能库」。
 *
 * 为什么需要它：系统提示词里讲的是**规矩**（只能通过工具改画布、别自己估坐标、
 * 别写 Markdown）。规矩解决「不犯错」，解决不了「做得好不好看」——
 * 一张流程图该不该从上往下、判断节点的两个出口怎么标、框里最多几个字，
 * 这些是**做法**，不是规矩。全塞进系统提示词有两个坏处：一是每轮都占
 * 一千多个 token，二是十条规范平铺在一段话里，模型只会记住最后三条。
 *
 * 所以拆成一份份技能：**按这次要做什么挑一两份**注入，其余的留在库里。
 *
 * 两道闸：`MAX_SKILLS`（最多注几份）和 `MAX_SKILL_CHARS`（一共多少字）。
 * 两者都是为了防止「技能把用户真正的要求挤掉」——提示词里最贵的位置
 * 是离用户那句话最近的地方。
 */

/** 画布状态信号。和关键词命中一起决定要不要注入某份技能。 */
export type SkillSignal =
  /** 画布是空的 —— 这次多半是从零开始画，排版规范最有用。 */
  | 'empty-canvas'
  /** 已经有连线 —— 大概率在改一张流程图，而不是摆几个孤立的框。 */
  | 'has-connectors'
  /** 元素很多 —— 已经画乱了，整理/对齐那套比新建那套更该说。 */
  | 'crowded-canvas'
  /** 有选中 —— 用户在对着某几个元素说话。 */
  | 'has-selection'
  /** 体检结论不为空 —— 画布上已经有毛病了。 */
  | 'has-findings';

export interface SkillTrigger {
  /** 用户这句话里出现任意一个就当命中。中文按子串匹配，不切词。 */
  keywords?: readonly string[];
  /** 画布状态命中任意一个。 */
  signals?: readonly SkillSignal[];
}

export interface AgentSkill {
  id: string;
  title: string;
  /** 一句话说清它管什么。用在文档和测试里，不进提示词。 */
  summary: string;
  when: SkillTrigger;
  /** 注入提示词的正文。纯文本，不要用 Markdown —— 它会原样出现在对话里。 */
  body: string;
  /** 同分时先注大的。默认 0。 */
  priority?: number;
}

/** 一次最多注几份技能。两份以上就开始互相抢注意力了。 */
export const MAX_SKILLS = 2;

/** 注入技能正文的总字数上限。超了就按分数从低往高丢。 */
export const MAX_SKILL_CHARS = 1400;

/** 关键词每命中一个记 2 分，状态信号记 1 分。 */
const KEYWORD_WEIGHT = 2;
const SIGNAL_WEIGHT = 1;

export const SKILL_LIBRARY: readonly AgentSkill[] = [
  {
    id: 'flowchart',
    title: '流程图',
    summary: '主干一条竖直的线，判断节点两个出口，失败分支往右下走。',
    when: {
      keywords: ['流程', '步骤', '审批', '登录', '注册', '下单', '支付', '退款', '判断', '分支', '走一遍'],
      signals: ['has-connectors'],
    },
    priority: 5,
    body: `这张图多半是流程图，按这个做法来：
· 主干从上往下一条线：开始 → 步骤 → 结束。别绕成 S 形，人的眼睛走竖直方向最省力。
· 判断节点用菱形，只有两个出口，线上的标签写「是」和「否」（或者具体条件），不要写「通过/不通过/成功/失败」四选一。
· 失败、异常这类分支往右下拖出去，挂在主干侧边；它们不该打断主干那条直线。
· 每个框里的字控制在十来个字，长句子拆成两个框。框里的字是给人扫的，不是给人读的。
· 摆之前先算高度：每层大约占 130 的竖直空间（框 60 + 空隙）。拿「层数 × 130」和上面那行「用户现在看到的范围」比一下 —— 算出来比可视高度还高时，别硬排成一条直到底，改成从中间折回左边再来一列，或者把纯线性的步骤并排放。
· 相邻两层的竖直间距一致（60 到 90 之间挑一个数，全图用同一个），同层元素左边缘或中心对齐。
· 连线优先用圆角折线（routing: 'elbow'），端点用 bottom / top，不要从框的中心连出去；画完复杂多分支图后可调用 tidy_canvas 自动对齐精排。
· 箭头必须留（默认就是）：流程图上的线是「从这里流到那里」，没有箭头就分不出先后。只有「只是归属、没有方向」的关系才写 arrow: 'none'。
· 画布上已经有别的图时，新图要隔开：中间至少留一整个框的空白，并加一行标题说清这是另一张图。两张图贴在一起，人会以为它们是一张。
· 「是」「否」这类标签在不同图里重复是正常的。体检提示「内容重复」时先看清是不是不同的图，不要为了消除提示去改标签。`,
  },
  {
    id: 'mindmap',
    title: '思维导图',
    summary: '中心在左，一层一层往下分：分组到成员各一条线，不许跳级连线。',
    when: {
      keywords: ['思维导图', '脑图', '大纲', '拆解', '头脑风暴', '要点'],
    },
    priority: 5,
    body: `这张图多半是思维导图，按这个做法来：
· 先把结构写成树，再摆位置。中心下面必须先有一层归类节点（「成员」「任务」这类词），具体的人或条目不直接连中心。以「课程作业分工」为例：
  课程作业分工 ──一条线── 成员 ──三条线── 成员 A / 成员 B / 成员 C
  每个成员再用三条线连他自己的三件事。
· 连线数跟着孩子数走：有几个孩子就出几条线；只有一个孩子时就是一条线，别把同一条关系画三遍，也别因为「成员」只有一个就把这层省掉。
· 不许跳级连线：孙子只连父节点，不能直接连回中心。
· 同层节点竖直等距排列，父节点居中于它的子节点之间；一个分组下的并列孩子别超过 5 个。
· 中心放左或正中，一级分组横向展开。最多四层，再往下并进叶子的文字里。
· 越靠近主干的字越短（2 到 4 个字），越往外可以越长。
· 连线用柔和曲线（routing: 'curve'），横向展开时从父的右边连到孩子的左边；叶子节点优先用圆角矩形（rounded），避免宽透明文本框让连线悬空；建完节点与连线后必须立刻调用一次 tidy_canvas，让算法自动算紧凑卡片尺寸、居中对齐位置和彩色分支主题。
· 连线写 arrow: 'none'：中心到分组是「属于」不是「流过去」，带箭头会读成流程。
· 摆之前先算宽度：每往右一级约 170 宽。拿「中心点的 x + 级数 × 170」和上面那行「用户现在看到的范围」比一下，会超出去就先把中心点往左挪。`,  },
  {
    id: 'architecture',
    title: '架构图 / 信息架构',
    summary: '分层摆放，同一层对齐，从上到下读。',
    when: {
      keywords: ['架构', '信息架构', '模块', '目录', '站点', '分层', '系统设计'],
    },
    priority: 4,
    body: `这张图多半是架构图或信息架构图，按这个做法来：
· 按层摆：从上往下一层一层排（用户层 / 应用层 / 数据层，或者一级栏目 / 二级栏目）。
· 同一层的元素顶边对齐、等间距，间距是全图统一的一个数。
· 层与层之间的竖直间距要比同层的水平间距大一点，眼睛才看得出「这是两段」。
· 连线写 arrow: 'none'（只是分层归属、没有方向）；确实要表达「请求从这层到那层」时才留箭头。
· 跨层的连线尽量短，别横穿整个画布；实在要横穿，就换个摆法。
· 每层可以配一个文字标签标出这一层是什么。
· 竖向也要算：一条链上的节点超过 5 个，就折成第二列（第二列从左边那列的底部接着往下，不要重叠），或者把同级的并排成一行 —— 一路排到底会排到用户看不见的地方。
· 摆之前先算宽度：同一层最宽那一行有几个节点，就按「节点数 × (节点宽 + 40)」估一下，和上面那行「用户现在看到的范围」比 —— 放不下就把这一层拆成两行，别一路排到屏幕外面去。`,
  },
  {
    id: 'layout',
    title: '排版基础',
    summary: '网格、等距、不重叠、留白 —— 新建任何东西都适用。',
    when: {
      signals: ['empty-canvas', 'crowded-canvas'],
    },
    priority: 3,
    body: `摆位置的时候守住这几条，画布就不会显得乱：
· 元素之间不留重叠。新建之前想一下这块地方是不是已经有东西了。
· 间距取一个数就一直用它（比如 60）。混用 40、75、110 会显得随手摆的。
· 同类的元素对齐同一条边（左对齐或中心对齐，二选一）。
· 画布四周留白，别把内容顶到边缘 —— 顶到边缘的图看起来像被裁掉的。`,
  },
  {
    id: 'tidy',
    title: '整理旧画布',
    summary: '画布乱就用 tidy_canvas 一键重摆；只有局部没对齐才用 arrange。',
    when: {
      keywords: ['整理', '排齐', '对齐', '乱', '重叠', '收拾', '规整'],
      signals: ['has-findings', 'crowded-canvas'],
    },
    priority: 4,
    body: `要整理一张已经画了点东西的画布：
· 先 review_canvas 看一眼到底哪儿乱（重叠、孤立、差一点对齐），别上来就挪。
· tidy_canvas 只是兜底：它按「连着的 / 文字相近的 / 同类型」分组重摆，摆出来是等距网格，读不出流程。用户嫌「整理完还是很丑」说的就是它 —— 它只保证不重叠，不保证好看。
· 有结构的图（流程、导图、架构）要自己算坐标：先用 update_elements 把主干按 140 的层距竖直排成一列（框高 60、留 80 空隙），同一个框的多个分支并排、横向 200 一列；判断节点的「否」分支放在右边 240 处、和判断节点同高；回边从起点左侧出去、从目标顶边中点落下来。
· 只有「差一点没对齐」「几处重叠」这种局部小毛病，才用 arrange_elements 在原位置上微调，不必整张重排。
· 一组改动做完再交下一组，落成一条 patch：用户在对话里看得见「它挪了哪些」，按一次撤销能整体退回去。别一个个挪 —— 十次工具调用就是十条撤销记录。
· 挪完要再看一眼：调 review_canvas 确认重叠和「差一点对齐」都清了；清了就停手，不要为了「更整齐」再挪一轮（那是把用户的图改成你的图）。
· 孤立节点不要擅自删，提一句让用户决定。
· 整理完用一句话说清你动了什么，别把每个坐标都念一遍。`,
  },
  {
    id: 'revise',
    title: '改已有的元素',
    summary: '先定位（search_elements 拿 id），再改；不确定就点名的问。',
    when: {
      keywords: ['改一下', '改成', '删掉', '删除', '重命名', '换成', '这个', '那个'],
      signals: ['has-selection'],
    },
    priority: 4,
    body: `用户在说画布上已经有的东西：
· 先把 id 定位准。有选中的就用选中的那几个；不确定就 search_elements 查一下，别猜。
· 用户说「这个」「那个」而你手上没有选中信息时，问一句是哪几个，不要凭位置猜 —— 猜错了改的是别的东西。
· 只改用户要求的那一处。顺手把旁边的也对齐、顺便改个名字，都是要挨骂的。
· 改完说清改了哪个（用它的文字说，别只报 id）。`,
  },
  {
    id: 'wording',
    title: '框里的字怎么写',
    summary: '动词开头、短句、别写句号、同一层保持同一词性。',
    when: {
      keywords: ['文案', '命名', '标题', '写点什么', '文字'],
    },
    priority: 2,
    body: `框里和连线上的文字：
· 步骤用动宾短语（「校验凭证」「写入订单」），不要写一整句话。
· 判断节点的文字是一个问题或条件（「凭证有效？」），不要写成「判断凭证是否有效」。
· 同一层保持同一词性 —— 三个框里两个是动词短语、一个是名词，读起来就断了。
· 不加句号。框里的字短，句号只会让排版难看。
· 连线标签两个字以内：「是」「否」「超时」「重试」。`,
  },
  {
    id: 'bigtask',
    title: '大任务怎么分步',
    summary: '先想清楚骨架再动手，分批创建，别一口气建五十个元素。',
    when: {
      keywords: ['完整', '一整套', '全部', '整个', '详细', '一步步'],
    },
    priority: 3,
    body: `用户要的东西比较大（一整套流程、一整张导图）：
· 先在脑子里定骨架（几层、每层几个），骨架错了摆得再齐也得重来。
· 分批创建：先主干，再分支。一次工具调用建十来个元素是舒服的量，五十个容易撞错误也难改。
· 每批建完看一眼结果（位置对不对、有没有叠），再建下一批。
· 全部做完再讲一句总结。中途不要每一步都汇报一次进度。`,
  },
  {
    id: 'er',
    title: '画 ER 图（实体-关系）',
    summary: '实体画矩形、属性画椭圆挂在实体旁、关系画菱形，多对多才需要菱形。',
    when: {
      keywords: ['ER', 'er图', 'E-R', '实体', '关系图', '数据库设计', '表结构'],
    },
    priority: 5,
    body: `画 ER 图（实体-关系图）的规矩：
· 实体是矩形（科室、病房、医生、病人），属性是椭圆，一个属性连一条细线挂在它的实体旁边，不要把所有属性堆在一侧。
· 实体之间的多对多关系用菱形（拥有、所属、入住、诊治），一对一和一对多不需要菱形，直接连线并标基数。
· 基数写在关系两端：1、n、m。同一张图里统一用同一种写法，不要一会儿 1 一会儿 1..1。
· 布局按「实体一列、属性围着转」：实体竖直排成主列（层距 200），它的属性排在左右两侧各一列、和实体同高、横向 220；关系菱形放在两个实体中间，别再往外推。
· 连线走直线：ER 图读的是「谁连谁」，弧线会绕到一起。
· 属性之间不要交叉：同一侧属性按字母或重要性从上往下排，连线不许跨过别的椭圆。
· 标题放左上角、字号大一级，别用大标题占满一行；整张图四周留 60 以上的空白。`,
  },
];

/** 出现这些情况说明画布「已经画乱了」，不用等用户说。 */
const CROWDED_ELEMENT_COUNT = 25;

export interface SkillCanvasFacts {
  elementCount: number;
  connectorCount: number;
  selectedCount: number;
  findingCount: number;
}

export function factsFromContext(facts: SkillCanvasFacts): readonly SkillSignal[] {
  const signals: SkillSignal[] = [];
  if (facts.elementCount === 0) signals.push('empty-canvas');
  if (facts.connectorCount > 0) signals.push('has-connectors');
  if (facts.elementCount >= CROWDED_ELEMENT_COUNT) signals.push('crowded-canvas');
  if (facts.selectedCount > 0) signals.push('has-selection');
  if (facts.findingCount > 0) signals.push('has-findings');
  return signals;
}

function scoreSkill(skill: AgentSkill, text: string, signals: readonly SkillSignal[]): number {
  let score = 0;
  let keywordHits = 0;
  for (const keyword of skill.when.keywords ?? []) {
    if (text.includes(keyword.toLowerCase())) {
      score += KEYWORD_WEIGHT;
      keywordHits += 1;
    }
  }

  /**
   * 有触发词的技能，**必须真的说到它**才入选。
   *
   * 只靠画布状态是不够的：桌面上有两条连线，用户说一句「你好」，不该因此
   * 收到一整段「流程图怎么画」——他没打算画流程图。状态只负责在说得沾边时
   * 加分，不负责自己把人叫起来。
   * 反过来，没有触发词的技能（比如「排版基础」）本来就是在任何新建动作下
   * 都该守的几条，状态命中就够。
   */
  const keywords = skill.when.keywords ?? [];
  if (keywords.length > 0 && keywordHits === 0) return 0;

  for (const signal of skill.when.signals ?? []) {
    if (signals.includes(signal)) score += SIGNAL_WEIGHT;
  }
  return score;
}

/**
 * 挑出这次该注入哪几份技能。
 *
 * 没有命中就返回空数组 —— **不要「没命中就全给」**：那等于回到「十条规范
 * 平铺」，而且会让模型以为用户在说这些技能里的东西。
 */
export function selectSkills(
  query: string,
  facts: SkillCanvasFacts,
  limit: number = MAX_SKILLS,
): AgentSkill[] {
  const text = query.toLowerCase();
  const signals = factsFromContext(facts);

  const scored = SKILL_LIBRARY.map((skill) => ({
    skill,
    score: scoreSkill(skill, text, signals),
  })).filter((entry) => entry.score > 0);

  // 分数高的先；同分按 priority；再同分按库里的顺序（稳定，同样的输入永远给同样的结果）。
  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const pa = a.skill.priority ?? 0;
    const pb = b.skill.priority ?? 0;
    if (pb !== pa) return pb - pa;
    return SKILL_LIBRARY.indexOf(a.skill) - SKILL_LIBRARY.indexOf(b.skill);
  });

  const picked: AgentSkill[] = [];
  let chars = 0;
  for (const entry of scored) {
    if (picked.length >= limit) break;
    const size = entry.skill.body.length;
    // 永远允许第一份进来：一份都不给的话这段提示词就白算了。
    if (picked.length > 0 && chars + size > MAX_SKILL_CHARS) continue;
    picked.push(entry.skill);
    chars += size;
  }
  return picked;
}

/**
 * 把技能渲染进提示词。
 *
 * 标题特意写成「参考做法」而不是「技能」：模型对「技能」这个词没有概念，
 * 容易当成一个要调用的工具；「参考做法」它知道是照着做的意思。
 */
export function renderSkills(skills: readonly AgentSkill[]): string[] {
  if (skills.length === 0) return [];
  const lines: string[] = ['', '## 参考做法（照着做，做完不用汇报你用了哪一条）'];
  for (const skill of skills) {
    lines.push('');
    lines.push(`【${skill.title}】`);
    lines.push(skill.body);
  }
  return lines;
}