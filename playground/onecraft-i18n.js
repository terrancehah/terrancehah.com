// OneCraft — language: English (the default text in the HTML and the rules
// files) and Simplified Chinese. Pure of the DOM except applyStatic(), so it
// also imports in Node.
//
// Three kinds of text are translated here:
//   - STRINGS: sentences and labels, looked up with t(key, vars). Each is
//     [english, chinese]. An english of null means "the text already in the
//     HTML", which applyStatic() remembers the first time it runs.
//   - NAMES: things the rules files own by key (weapon types, traits,
//     materials, ...). nm.type('sword') gives the label in the current
//     language, falling back to the rules file's English.
//   - Wrappers (describeL, describeEventL, pureTextL, randomNameL) that
//     write the rules' pros/cons, fight log, pure-build text and random
//     names in Chinese, and hand English back to the rules file untouched.

import { TYPES } from './onecraft-shape.js';
import {
	ASPECTS, TRAITS, TRAIT_BLURB, LIQUIDS, RARITY, BLESSINGS, BLESSERS, WIELDERS, MATERIALS, ODDITY_BONUSES,
	describe, describeEvent, pureText, randomName, pick,
} from './onecraft-rules.js';
import { ODDITIES } from './onecraft-oddities.js';

export const LANGS = ['en', 'zh'];
const LANG_KEY = 'oneCraft.lang';

const detect = () => {
	try { if (typeof navigator !== 'undefined' && /^zh/i.test(navigator.language || '')) return 'zh'; } catch { /* no navigator */ }
	return 'en';
};
let lang = (() => {
	try {
		const saved = typeof localStorage !== 'undefined' && localStorage.getItem(LANG_KEY);
		if (LANGS.includes(saved)) return saved;
	} catch { /* storage blocked */ }
	return detect();
})();
const listeners = [];

export const getLang = () => lang;
export function setLang(l) {
	if (!LANGS.includes(l)) return;
	lang = l;
	try { localStorage.setItem(LANG_KEY, l); } catch { /* private mode: it just won't be remembered */ }
	if (typeof document !== 'undefined') applyStatic();
	for (const fn of listeners) fn(l);
}
export const onLangChange = (fn) => { listeners.push(fn); };

// ------------------------------------------------------------ strings ---

const STRINGS = {
	// ---- shared
	'nav.back': ['← Back', '← 返回'],
	'common.close': ['Close', '关闭'],
	'sep.item': [', ', '、'],
	'sep.clause': [', ', '，'],
	'sep.list': ['. ', '；'],
	'sep.and': [' & ', '、'],
	'sep.colon': [': ', '：'],
	'lang.aria': ['Switch to Chinese', '切换到 English'],
	'audio.mute': ['Mute sound', '静音'],
	'audio.unmute': ['Turn sound on', '打开声音'],
	'audio.muteMusic': ['Mute music', '关掉音乐'],
	'audio.unmuteMusic': ['Turn music on', '打开音乐'],
	'tab.aria': [null, '游戏栏目'],
	'tab.forge': [null, '锻造'],
	'tab.armory': ['Armory', '武器库'],
	'tab.duels': ['Duels', '决斗'],
	'tab.smith': ['Smith', '铁匠'],

	// ---- home
	'home.draw': [null, '画一把武器'],
	'home.continue': ['Continue your weapon →', '接着打造 →'],
	'fallback.hall': [null, '这儿看不了 3D，不过照样能打铁。'],
	'fallback.forge': [null, '这设备看不了 3D，不过武器照样好使。'],
	'fallback.quench': [null, '这儿看不了 3D，不过照样能淬火。'],
	'fallback.bless': [null, '这儿看不了 3D，不过祝福照样算数。'],
	'fallback.carousel': [null, '这儿看不了 3D，不过照样能选战士。'],
	'fallback.showcase': [null, '这设备看不了 3D。'],

	// ---- draw
	'draw.title': [null, '一笔画完，穿过手心。'],
	'draw.mirror': [null, '镜像'],
	'draw.infoAria': [null, '怎么画'],
	'draw.sheetAria': [null, '画板'],
	'draw.screenAria': [null, '画你的武器'],
	'draw.hand': [null, '手'],
	'draw.weight': [null, '重量'],
	'draw.reach': [null, '攻距'],
	'draw.redraw': ['Redraw', '重画'],
	'draw.read': [null, '给铁匠看 →'],
	'draw.gotit': [null, '知道啦'],
	'draw.throughHand': ['through the hand…', '穿过手心…'],
	'draw.hmm': ['hmm…', '嗯…'],
	'draw.almost': ['almost…', '快了…'],
	'draw.h.short': ['Keep going! One stroke, all the way round the outline.', '继续画！一笔到底，绕完整个轮廓。'],
	'draw.h.open': ['So close! Finish near where you started so the smith can seal it.', '就差一点！收笔靠近起点，铁匠才好封口。'],
	'draw.h.grip': ["The hand can't reach it! Draw through the dashed ring.", '手够不着！笔要穿过虚线圈。'],
	'draw.h.tangled': ['Too tangled for the anvil. Try a cleaner outline with fewer crossings.', '乱成一团，铁砧都傻眼了。画干净点，少交叉。'],
	'draw.h.small': ['A bit small to hold. Draw it bigger!', '太小，拿不住。画大点！'],
	'draw.info.h1': [null, '怎么画武器'],
	'draw.info.s1': [null, '<b>一笔</b>画出整个轮廓。收笔靠近起点，缺口会自动封上。'],
	'draw.info.s2': [null, '穿过虚线<b>手环</b>的那一段，就是握把。'],
	'draw.info.s3': [null, '<b>镜像</b>只画一半，另一半沿折线自动对称。'],
	'draw.info.s4': [null, '画得越大，武器越大、越重、够得越远。'],
	'draw.info.h2': [null, '铁匠怎么看形状'],
	'draw.info.sword': [null, '<b>剑</b>：长长的刃，常带护手。'],
	'draw.info.axe': [null, '<b>斧</b>：宽宽的刃，伸向一侧。'],
	'draw.info.mace': [null, '<b>锤</b>：柄上顶着又大又沉的头（大榔头也算）。'],
	'draw.info.spear': [null, '<b>矛</b>：长杆顶着个小尖。'],
	'draw.info.scythe': [null, '<b>镰刀</b>：长长的弯刃挂在一侧。'],
	'draw.info.wand': [null, '<b>魔杖</b>：一根棍子顶着个小头，或者弯成钩。'],
	'draw.info.bow': [null, '<b>弓</b>：弯弯的弓，有弦没弦都行。'],
	'draw.info.relic': [null, '<b>神器</b>：少数传说武器，画得够像，就能直接领一把现成的，独一无二。'],
	'draw.intro.1': [null, '<b>一笔</b>画出整个轮廓。'],
	'draw.intro.2': [null, '让轮廓穿过<b>手环</b>，那一段就是握把。'],
	'draw.intro.3': [null, '收笔靠近起点，缺口我们来封。'],

	// ---- read
	'read.eyebrow': [null, '铁匠眯起了眼…'],
	'read.lead': ['What could it be…?', '这会是啥呢…？'],
	'read.leadType': ['It could be', '看着像'],
	'read.leadNamed': ["It's", '它是'],
	'read.named': ['the {name}', '{name}'],
	'read.verdict': ['It could be {type}!', '看着像{type}！'],
	'read.verdictNamed': ['This is the {name}!', '这就是{name}！'],
	'read.verdictOdd': ['What on earth…?!', '这啥玩意儿…？！'],
	'read.goOwned': ['To your armory →', '去武器库 →'],
	'read.goNamed': ['Take it →', '收下它 →'],
	'read.goForge': ['Forge it →', '开锻！→'],
	'read.thinking': ['The smith is thinking…', '铁匠琢磨着呢…'],
	'read.noteOwned': ['already yours: one of a kind, it waits in your armory', '早就归你了：独一无二，在武器库等着呢'],
	'read.noteNamed': ['a legend, forged and ready', '传说神兵，现成的，拿走就行'],
	'read.noteOdd': ['never seen anything like it. bonus: {bonus}!', '这玩意儿铁匠头回见。奖励：{bonus}！'],
	'read.surprise': ['a surprise', '一个惊喜'],
	'read.final': [null, '铁匠一锤定音。不是你想的那样？重画！'],

	// ---- forge
	'forge.title': [null, '锻造'],
	'forge.guideAria': [null, '怎么锻造'],
	'seam.headAria': ['Circle the head', '圈出头部'],
	'seam.headTxt': ['✎ head', '✎ 头部'],
	'seam.stringAria': ['Circle the string', '圈出弦'],
	'seam.stringTxt': ['✎ string', '✎ 弦'],
	'seam.gripAria': ['Circle the grip', '圈出握把'],
	'seam.gripTxt': ['✎ grip', '✎ 握把'],
	'hint.pen': [null, '用手指在武器上圈一圈'],
	'lasso.bar': ['Mark the parts', '标记部位'],
	'lasso.undo': ['Undo', '撤销'],
	'lasso.clear': ['Clear', '清空'],
	'lasso.done': ['Done', '好了'],
	'lasso.added': ['Marked the <b>{part}</b>.', '<b>{part}</b>标好了。'],
	'lasso.removed': ['Loop taken off the <b>{part}</b>.', '<b>{part}</b>少了一圈。'],
	'lasso.cleared': ['<b>{part}</b> cleared.', '<b>{part}</b>清空了。'],
	'lasso.missed': ['That loop held nothing. Draw it bigger.', '这圈里啥也没有，圈大点。'],
	'lasso.noString': ['Circle the <b>string</b> with your finger.', '用手指把<b>弦</b>圈起来。'],
	'lasso.pen': ['Circle the {part} with your finger', '用手指把{part}圈起来'],
	'part.group': [null, '部位'],
	'part.head': ['Head', '头部'],
	'part.haft': ['Haft', '杆身'],
	'part.grip': ['Grip', '握把'],
	'part.string': ['String', '弦'],
	'part.body': ['Body', '弓身'],
	'job.head': ['power & crit', '威力和暴击'],
	'job.haft': ['durability & block', '耐久和格挡'],
	'job.grip': ['speed & magic', '速度和魔力'],
	'job.string': ['power & crit', '威力和暴击'],
	'job.body': ['durability & block', '耐久和格挡'],
	'forge.material': [null, '材料'],
	'forge.numbers': [null, '武器数据'],
	'forge.empower': [null, '赋能 →'],
	'forge.partNow': ['<b>{part}</b> <span>{job}</span> · pick its material <small>(tap the weapon for another part)</small>', '<b>{part}</b> <span>{job}</span> · 挑个材料 <small>（点武器可换部位）</small>'],
	'forge.partTip': ['<b>{part}</b> · {job}<br><small>pick its material below ↓</small>', '<b>{part}</b> · {job}<br><small>在下面挑材料 ↓</small>'],
	'forge.useFor': ['Use {mat} for the {part}', '{part}用{mat}'],
	'forge.middle': ['Middle of the pack on everything.', '样样都是中不溜丢。'],
	'forge.heavier': ['Heavier', '更重'],
	'forge.lighter': ['Lighter', '更轻'],
	'forge.weightX': ['weight ×{d}', '重量 ×{d}'],
	'forge.rowAria': ['{label}: {n} of 5', '{label}：{n}/5'],
	'forge.seamKept': ['Seam left as it was.', '接缝没动。'],
	'forge.headStarts': ['The <b>head</b> starts here.', '<b>头部</b>从这儿开始。'],
	'forge.gripEnds': ['The <b>grip</b> ends here.', '<b>握把</b>到这儿结束。'],
	'forge.penHead': ['Draw where the head starts, across the weapon', '在武器上画一条线：头部从这儿开始'],
	'forge.penGrip': ['Draw where the grip ends, across the weapon', '在武器上画一条线：握把到这儿结束'],
	'forge.turnTap': ['Drag to turn, tap a part', '拖动转一转，点一下选部位'],
	'fmt.hit': ['{v}/hit', '{v}/下'],
	'fmt.unbreakable': ['unbreakable', '打不烂'],
	'fmt.blows': ['{v} blows', '{v} 下'],
	'pure.found': ['Discovered!', '发现啦！'],
	'pure.line': ['<b>Pure {mat}</b>: {peak}{lost}.', '<b>纯{mat}</b>：{peak}{lost}。'],
	'pure.lost': [', but {list} sink lower', '，代价是{list}垫底'],
	'guide.title': [null, '怎么锻造'],
	'guide.hParts': [null, '三个部位'],
	'guide.head': ['<b>Head</b>: power and crit.', '<b>头部</b>：威力和暴击。'],
	'guide.haft': ['<b>Haft</b>: durability and block.', '<b>杆身</b>：耐久和格挡。'],
	'guide.grip': [null, '<b>握把</b>：速度和魔力。'],
	'guide.string': ['<b>String</b>: power and crit.', '<b>弦</b>：威力和暴击。'],
	'guide.body': ['<b>Body</b>: durability and block.', '<b>弓身</b>：耐久和格挡。'],
	'guide.hStats': [null, '属性是什么意思'],
	'guide.sPower': [null, '<b>威力</b>：每一击打得多重。'],
	'guide.sCrit': [null, '<b>暴击</b>：一击打得格外重的几率。'],
	'guide.sDur': [null, '<b>耐久</b>：能挨多少下才会裂开。'],
	'guide.sBlock': [null, '<b>格挡</b>：把一击挡开的几率。'],
	'guide.sSpeed': [null, '<b>速度</b>：挥得有多快。越重的武器挥得越慢。'],
	'guide.sMagic': [null, '<b>魔力</b>：淬火时给你的力量带来多少好运。'],
	'guide.hMat': [null, '材料'],
	'guide.mat': [null, '点一个部位，再挑材料。<span class="up">▲</span> 表示加强，<span class="down">▼</span> 表示削弱。材料越重，每一挥都越慢。'],
	'guide.hSecret': [null, '秘密'],
	'guide.secret': [null, '有些组合比看上去强得多。多试试！'],

	// ---- empower
	'empower.title': [null, '赋能'],
	'empower.tabQuench': [null, '1 · 淬火'],
	'empower.tabBless': [null, '2 · 祝福'],
	'empower.quench': ['Quench', '淬火'],
	'empower.blessing': ['Blessing', '祝福'],
	'empower.step': ['Step {i} of {n} · {name}', '第 {i}/{n} 步 · {name}'],
	'empower.finish': ['Finish →', '搞定 →'],
	'empower.next': ['Next →', '下一步 →'],
	'quench.hiss': [null, '嘶——！'],
	'quench.skip': [null, '点一下跳过'],
	'quench.liquids': [null, '淬火液体'],
	'quench.helpTitle': [null, '淬火是怎么回事'],
	'quench.flasks': ['{left} of {total} quenches left', '还剩 {left}/{total} 次淬火'],
	'quench.none': ['No quenches left', '淬火次数用完啦'],
	'quench.title': ['Quenched', '淬好啦！'],
	'quench.retitle': ['Re-quenched', '再淬一次！'],
	'quench.now': ['Now', '现在'],
	'quench.new': ['New', '新的'],
	'quench.keep': ['Keep old', '留着旧的'],
	'quench.take': ['Take new', '换上新的'],
	'quench.stronger': ['Stronger roll', '这次更强'],
	'quench.weaker': ['Weaker roll', '这次更弱'],
	'quench.help': [
		'A smith quenches hot steel by plunging it into a tub of liquid to harden it. Here, the liquid also gives the weapon its power: each one always grants the power written on it, and luck decides how strong. Every roll is common, rare or legendary. Your grip\'s magic pushes rolls upward, and ★ marks powers your grip\'s material adds 20% to.',
		'铁匠把烧红的钢扔进液体里“滋啦”一下，钢就变硬了。在这儿，液体还会给武器加力量：每种液体只给身上写的那个力量，强弱全看运气。每次淬火都会得到普通、稀有或传说。握把的魔力会把点数往上推，★ 是握把材料额外加成 20% 的力量。',
	],
	'liquid.loves': ['Your grip loves this power', '你的握把爱死这个力量了'],
	'liquid.aria': ['{liquid}: grants {power}{love}', '{liquid}：赋予{power}{love}'],
	'liquid.ariaLove': [', your grip loves it', '，你的握把超爱它'],
	'liquid.gives': ['gives', '赋予'],
	'liquid.odds': ['Chance: common {c}, rare {r}, legendary {l}', '概率：普通 {c}，稀有 {r}，传说 {l}'],
	'liquid.love': ['★ Your {mat} grip loves it: +{pct} strength.', '★ 你的{mat}握把爱死它了：强度 +{pct}。'],
	'liquid.keep': ['You keep {cur} unless you take the new one.{knows}', '你的{cur}不会丢，新的不满意就留着旧的。{knows}'],
	'liquid.knows': [' This tub knows it already: better odds.', '这桶液体跟它混熟了，手气更好。'],
	'liquid.btn': ['Quench in {liquid}', '放进{liquid}淬火'],
	'liquid.rebtn': ['Re-quench', '再淬一次'],
	'power.kind': ['{kind} power · from {from}', '{kind}力量 · 来自{from}'],
	'power.tub': ['the tub', '淬火桶'],
	'power.strength': ['Strength: {n}', '强度：{n}'],
	'power.arenaFighter': ["These numbers include your grip's magic and fighter.", '上面的数字已经算上握把魔力和战士了。'],
	'power.arenaGrip': ["These numbers include your grip's magic.", '上面的数字已经算上握把魔力了。'],
	'power.badge': ["Your weapon's power: {r} {power}. Show details.", '武器的力量：{r}{power}。点开看详情。'],
	'bless.who': [null, '谁来祝福'],
	'bless.note': ['{who} blesses it…', '{who}正在赐福…'],
	'bless.someone': ['Someone', '某位大人物'],
	'bless.toast': ['{who} blessed it. {list}.', '{who}赐福了！{list}。'],
	'bless.aria': ['{who}: {gift}', '{who}：{gift}'],

	// ---- fighter
	'fighter.title': [null, '选个战士'],
	'fighter.prev': [null, '上一个战士'],
	'fighter.next': [null, '下一个战士'],
	'fighter.sub': ['Who carries {name} into the arena{against}? Turn the plinth to meet them.', '让谁扛着「{name}」上场？{against}转转台子挑个人。'],
	'fighter.against': [' against {foe}', '对手是{foe}。'],
	'fighter.of': ['{role} · {i} of {n}', '{role} · 第 {i}/{n} 位'],
	'fighter.goEntry': ['Send {name} with this entry →', '让{name}带着这把兵器参战 →'],
	'fighter.go': ['Fight with {name} →', '让{name}上场 →'],
	'fighter.mastery': ['Mastery: {what}', '擅长：{what}'],
	'mastery.knight': ['swords', '剑'],
	'mastery.duelist': ['spears and scythes', '长枪和镰刀'],
	'mastery.brute': ['maces and axes', '锤和斧'],
	'mastery.mystic': ['magic staffs (and every quench is stronger)', '法杖（淬火力量也更强）'],
	'mastery.monk': ['bows, guns and light weapons', '弓、枪和轻兵器'],

	// ---- the smith's sleep-talk (home): what he remembers of a relic not found
	// yet. One set of four per relic (a..e), from vague to a near give-away.
	'hint.a1': ['…zzz… salt in the air… he left home the night the stars went out…', '…呼…海风咸咸的…星星熄灭那晚，他离开了家…'],
	'hint.a2': ['…mmm… they swung it like a sword… never needed an edge, though…', '…嗯…他们拿它当剑使…可它压根不用开刃…'],
	'hint.a3': ['…snrk… it had teeth… only on the one side… right at the end…', '…呼噜…它长着牙…只长在一边…就在顶头…'],
	'hint.a4': ['…zzz… long round stick… guard round the hand… and a crown’s teeth, one side only, up top…', '…呼…一根长长的圆棍…护手圈住手…顶上只在一边…长着皇冠样的齿…'],
	'hint.b1': ['…zzz… deep water… something down there kept the whole sea from stirring…', '…呼…好深的水…底下有个东西，镇得整片海都不敢动…'],
	'hint.b2': ['…mmm… heavier than a mountain… and yet someone tucked it behind his ear…', '…嗯…比一座山还沉…可有人把它塞在耳朵后头…'],
	'hint.b3': ['…snrk… both ends the same… each one fatter than the middle…', '…呼噜…两头一个样…都比中间粗一圈…'],
	'hint.b4': ['…zzz… one straight thin rod… then a short thick band on the top… and another on the bottom…', '…呼…画一根直直的细棍…上头套一截短短的粗箍…下头也套一截…'],
	'hint.c1': ['…zzz… red… red as the sea after… and something thrown clear up to the moon…', '…呼…好红…事后的海那么红…有个东西，一扔扔到了月亮上…'],
	'hint.c2': ['…mmm… two strands wound round each other… no wall of light could stop it…', '…嗯…两股绞在一块儿…什么光墙都挡不住它…'],
	'hint.c3': ['…snrk… at the top it splits… two long points, side by side…', '…呼噜…到了顶上就分岔…两个长长的尖，并排着…'],
	'hint.c4': ['…zzz… a thin long shaft… then it parts in two… long prongs, a gap between, nearly closing at the tips…', '…呼…一根细长的杆子…往上分成两股…长长的叉，中间空着，尖儿快要合拢…'],
	'hint.d1': ['…zzz… pink ribbons… a girl late for school… she fought at night, though…', '…呼…粉色的缎带…有个老迟到的小姑娘…可她夜里打架…'],
	'hint.d2': ['…mmm… never cut a thing with it… it only made them better…', '…嗯…她从不拿它伤人…一挥，反倒把人治好了…'],
	'hint.d3': ['…snrk… a moon on top… the thin kind, both horns pointing up…', '…呼噜…顶上有个月亮…弯弯的那种，两个角朝上…'],
	'hint.d4': ['…zzz… a slim little handle… on it a big crescent, scooped deep, open to the sky…', '…呼…一根细细的小柄…上面顶个大月牙…挖得深深的，口朝天…'],
	'hint.e1': ['…zzz… flowers in an old church… and a lad who said he used to be a soldier…', '…呼…破教堂里开着花…有个小子，说自己从前当过兵…'],
	'hint.e2': ['…mmm… too big to be called a sword, really… he wore it on his back…', '…嗯…那么大，都不好意思叫剑了…他就背在背上…'],
	'hint.e3': ['…snrk… one side runs straight to the point… the other cuts across to meet it…', '…呼噜…一边直直地通到尖…另一边斜着切过去凑它…'],
	'hint.e4': ['…zzz… a slab wide as a door… top sliced off on a slant… tiny guard… long plain grip…', '…呼…刃宽得像门板…顶上斜着削一刀…护手小小的…握把长长的，啥花样没有…'],
	'read.noteNear': ["he squints: “I've seen one like this… once. Not quite, though.”", '他眯起眼：“这样的我见过一回…就差那么一点。”'],

	// ---- showcase
	'show.behold': ['Behold', '快看！'],
	'show.backAria': [null, '回武器库'],
	'show.zoomIn': [null, '放大'],
	'show.zoomOut': [null, '缩小'],
	'show.expand': ['Expand', '放大查看'],
	'show.shrink': ['Close the large view', '收起大图'],
	'show.expanded': ['Weapon view', '武器大图'],
	'show.nameIt': [null, '起个名'],
	'show.dice': [null, '随机取名'],
	'show.save': [null, '收好'],
	'show.toArena': [null, '进竞技场 →'],
	'show.melt': [null, '熔掉'],
	'show.share': [null, '分享'],
	'show.duel': ['Duel', '决斗'],
	'show.everything': [null, '这把武器的全部本事'],
	'kind.relic': ['relic', '神器'],
	'kit.power': ['Power', '力量'],
	'kit.blessing': ['Blessing', '祝福'],
	'kit.oddity': ['Oddity', '怪奇'],
	'kit.made': ['Made of', '材质'],
	'kit.from': ['from {who}', '来自{who}'],
	'kit.materials': ['Materials', '材料'],
	'kit.record': ['Record', '战绩'],
	'kit.winsLosses': ['{w} wins, {l} losses', '{w} 胜 {l} 负'],
	'rec.win.one': ['{n} win', '{n} 胜'],
	'rec.win.other': ['{n} wins', '{n} 胜'],
	'rec.loss.one': ['{n} loss', '{n} 负'],
	'rec.loss.other': ['{n} losses', '{n} 负'],
	'rec.rate': ['{p}% won', '胜率 {p}%'],
	'rarity.unique': ['1 of 1', '独一无二'],
	'rec.none': ['No duels yet', '还没打过'],
	'num.damage': ['Damage', '伤害'],
	'num.swings': ['Swings/s', '每秒挥击'],
	'num.health': ['Health', '血量'],
	'num.lasts': ['Lasts', '耐久'],
	'num.dodge': ['Dodge', '闪避'],

	// ---- arena
	'arena.aria': [null, '竞技场'],
	'arena.speed': ['Speed: {n}×', '速度：{n}×'],
	'arena.skip': [null, '直接看结果'],
	'arena.vs': [null, 'VS'],
	'arena.wear': [null, '耐久'],
	'arena.logAria': [null, '战斗记录'],
	'arena.draws': ['{name} draws', '{name}亮出了'],
	'arena.yours': [' · one of yours!', ' · 你的手艺！'],
	'arena.noGl': ['3D unavailable: following the fight by ear', '看不了 3D：靠耳朵听这场架'],
	'arena.fight': ['Fight!', '开打！'],
	'arena.someone': ['Someone', '某人'],
	'arena.challenger': ['Challenger', '挑战者'],
	'fight.clang': ['CLANG!', '铛！'],
	'fight.parry': ['PARRY!', '招架！'],
	'fight.thrown': ['thrown off', '被震开'],
	'fight.crack': ['CRACK!', '咔啦！'],
	'fight.crit': ['{verb}!!', '暴击！！'],
	'fight.dodge': ['dodge', '闪开'],
	'fight.whiff': ['whiff', '挥空'],
	'status.chill': ['chill {n}/3', '寒意 {n}/3'],
	'fx.stagger': ['dazed', '头晕眼花'],
	'fx.thorns': ['thorns', '荆棘'],
	'fx.wind': ['second wind ready', '留着第二口气'],
	'result.stampWin': ['VICTORY!', '胜利！'],
	'result.stampLoss': ['DEFEAT...', '输啦…'],
	'stat.frozen': ['frozen!', '冻住了！'],
	'stat.cracked': ['cracked', '裂了'],
	'stat.burning': ['burning', '着火'],
	'stat.poison': ['poison ×{n}', '中毒 ×{n}'],

	// ---- result
	'result.victory': ['Victory', '胜利'],
	'result.defeat': ['Defeated', '落败'],
	'result.win': ['{name} wins with {hp} hp to spare in {s} s.', '「{name}」赢得漂亮，还剩 {hp} 点血，才用了 {s} 秒！'],
	'result.loss': ['{name} got you this time. {s} s of bravery.', '这回是「{name}」技高一筹。你硬撑了 {s} 秒，算条好汉。'],
	'result.cardAlt': ['Shareable weapon card', '可分享的武器卡'],
	'result.rematch': [null, '再来一局'],
	'result.share': [null, '分享卡片'],
	'result.home': [null, '首页'],

	// ---- armory, duels, smith
	'armory.empty': [null, '还一把都没锻呢。锻好的武器都挂在这儿。'],
	'armory.hint': [null, '点一把武器，用 3D 细看。'],
	'armory.sort': [null, '先看'],
	'armory.sortNew': [null, '最新'],
	'armory.sortRarity': [null, '最稀有'],
	'armory.sortWins': [null, '赢得最多'],
	'armory.sortType': [null, '按兵器'],
	'armory.inspect': ['Inspect {name}', '细看「{name}」'],
	'armory.noPower': ['No power', '没附加力量'],
	'armory.w': ['{n}W', '{n}胜'],
	'armory.l': ['{n}L', '{n}负'],
	'duels.sub': [null, '挑个对手，瞧瞧他扛着什么。你用<b data-bind="duel-weapon">你最新的武器</b>上场。'],
	'duels.swap': ['Swap ⇄', '换武器 ⇄'],
	'duels.swapAria': ['Swap your duel weapon (now {name})', '更换决斗武器（现用「{name}」）'],
	'armory.pick': ['Pick a weapon for your duels', '为你的决斗挑一把武器'],
	'armory.pickCancel': ['Cancel', '取消'],
	'armory.pickAria': ['Use {name} for duels', '用「{name}」去决斗'],
	'duels.nothing': ['nothing yet', '还没有'],
	'duels.first': ['Draw your first weapon', '画你的第一把武器'],
	'duels.sealed': ['weapon sealed', '武器封印中'],
	'duels.forgedByYou': [' · forged by you', ' · 出自你手'],
	'duels.fight': ['Fight', '开打'],
	// ---- ranked online
	'online.tabDuel': ['Duel', '对决'],
	'online.tabEntries': ['Entries', '参战兵器'],
	'online.tagRanked': ['Ranked', '天梯'],
	'online.rankAria': ['Ranked #{pos}, rating {n}', '天梯第{pos}名，积分{n}'],
	'online.ratedAria': ['Rating {n}', '积分{n}'],
	'online.tagUnranked': ['Unranked · friendly', '友谊赛'],
	'online.tagHouse': ['Training', '练习'],
	'online.practice': ['Practice', '练习'],
	'online.ranked': ['Ranked', '天梯'],
	'online.board': ['Rankings', '排行榜'],
	'online.joinTitle': ['Join the ranked ladder', '加入天梯'],
	'online.joinSub': ['Pick a name. Enter up to three weapons and take on other smiths\' entries.', '取个名号，最多报上三把参战兵器，去挑战其他铁匠的参战兵器。'],
	'online.namePh': ['Your smith name', '你的铁匠名号'],
	'online.join': ['Join', '加入'],
	'online.haveCode': ['Have a recovery code?', '有恢复码？'],
	'online.noCode': ['Never mind', '算了'],
	'online.codePh': ['Recovery code', '恢复码'],
	'online.restore': ['Restore', '找回账号'],
	'online.recoveryTitle': ['Your recovery code', '你的恢复码'],
	'online.recoveryNote': ['Keep this to move to another phone. It is shown only once.', '留好它，换手机时要用。只显示这一次。'],
	'online.copy': ['Copy', '复制'],
	'online.copied': ['Copied', '已复制'],
	'online.gotIt': ['Got it, keep going', '记下了，继续'],
	'online.codeSure': ['Have you saved the code? It won\'t be shown again.', '恢复码记好了吗？之后就不再显示了。'],
	'online.codeSaved': ['I saved it', '记好了'],
	'online.codeBack': ['Go back', '先回去'],
	'online.hello': ['Ranked as {name}', '天梯 · {name}'],
	'online.champions': ['Your entries', '你的参战兵器'],
	'online.slot': ['Slot {n}', '第 {n} 位'],
	'online.slotEmpty': ['Empty', '空着'],
	'online.setChampion': ['Enter a weapon', '设为参战兵器'],
	'online.changeFighter': ['Change ', '更换'],
	'online.changeChampion': ['Swap weapon', '更换武器'],
	'online.retire': ['Retire', '撤下'],
	'online.find': ['Find opponent', '找对手'],
	'online.searching': ['Looking for a rival…', '正在找对手…'],
	'online.loading': ['Fetching from the hall…', '正在加载…'],
	'online.rating': ['Rating {n}', '积分 {n}'],
	'online.pickSlot': ['Pick an entry for slot {n}', '为第 {n} 位挑一把参战兵器'],
	'online.sending': ['Entering your weapon…', '正在报名参战…'],
	'online.champSet': ['{name} is entered.', '「{name}」已列入参战兵器。'],
	'online.noWeapons': ['Forge a weapon first, then enter it here.', '先锻一把武器，再来报名。'],
	'online.noOpponent': ['No rival found yet. Try again soon.', '暂时没找到对手，过会儿再来。'],
	'online.foeTitle': ['{owner}\'s entry', '{owner}的参战兵器'],
	'online.ratingWord': ['Rating', '积分'],
	'online.foeRatingChange': ["{owner}'s rating {delta}", '{owner} 的积分 {delta}'],
	'online.foeRating': ['Rating {n}', '积分 {n}'],
	'online.relicCloth': ['A relic, still under cloth', '盖着布的神兵'],
	'online.hidden': ['???', '？？？'],
	'online.fight': ['Fight', '开打'],
	'online.again': ['Another rival', '换个对手'],
	'online.fighting': ['Heading for the arena…', '这就上场…'],
	'online.ratingChange': ['Rating {before} → {after} ({delta})', '积分 {before} → {after}（{delta}）'],
	'online.resultWin': ["Your {name} beat {owner}'s {foe}.", '你的「{name}」赢了{owner}的「{foe}」。'],
	'online.resultLoss': ["Your {name} fell to {owner}'s {foe}.", '你的「{name}」败给了{owner}的「{foe}」。'],
	'online.backRanked': ['Back to duels', '回对决'],
	'online.err.network': ['The ink ran dry: no connection. Check your network and try again.', '墨干了：连不上网。检查一下网络再试。'],
	'online.err.limit': ['Easy, smith. Too many requests. Try again in a minute.', '别急，铁匠。请求太频繁了，过一分钟再试。'],
	'online.err.auth': ['The hall does not know this account. Restore it with your recovery code.', '天梯认不出这个账号。请用恢复码找回。'],
	'online.err.bad': ['The hall turned that down. Check what you typed.', '天梯没有接受，检查一下填写的内容。'],
	'online.err.rules': ['The game was updated. Refresh the page to keep dueling.', '游戏已更新。刷新页面后才能继续对决。'],
	'online.err.server': ['The ranked hall is having trouble. Try again later.', '天梯那边出了点岔子，稍后再试。'],
	'online.err.name': ['Pick a name of 1 to 20 characters.', '名号要 1 到 20 个字。'],
	'online.err.code': ['Type your recovery code first.', '先填上恢复码。'],
	'online.retry': ['Try again', '重试'],
	'online.boardTitle': ['Legendary Arms Leaderboard', '神兵利器排行榜'],
	'online.boardEmpty': ['Nobody is on the board yet.', '榜上还没有人。'],
	'online.yours': ['yours', '你的'],
	'online.by': ['by {owner}', '{owner}的'],
	'online.history': ['Recent ranked duels', '近期天梯战绩'],
	'online.historyEmpty': ['No ranked duels yet.', '还没打过天梯。'],
	'online.histRow': ['{you} vs {foe} ({owner})', '「{you}」对「{foe}」（{owner}）'],
	'online.won': ['Won', '胜'],
	'online.lost': ['Lost', '负'],
	'online.agoNow': ['just now', '刚刚'],
	'online.agoMin': ['{n} min ago', '{n} 分钟前'],
	'online.agoHour': ['{n} h ago', '{n} 小时前'],
	'online.agoDay': ['{n} d ago', '{n} 天前'],
	'armory.pickSlot': ['Pick a weapon to enter in slot {n}', '为第 {n} 位挑一把参战兵器'],
	'smith.title': [null, '铁匠'],
	'settings.title': [null, '声音和画面'],
	'settings.sound': [null, '音效'],
	'settings.music': [null, '音乐'],
	'settings.shake': [null, '画面震动'],
	'smith.hRecord': [null, '你的战绩'],
	'smith.hRelics': [null, '寻找神器'],
	'smith.hunt1': [null, '<b>画</b> 有些形状会唤醒神器。没有清单，也没有配方，得靠你自己画出来'],
	'smith.hunt2': [null, '<b>听</b> 铁匠会在锻造页打瞌睡，说梦话，说的都是你还没找到的神器'],
	'smith.hunt3': [null, '<b>锻</b> 武器锻得越多，他的梦话就越明白'],
	'smith.hunt4': [null, '<b>差一点</b> 差点就画对了？他会更常提起它'],
	'smith.hunt5': [null, '<b>对决</b> 你没有的神器会裹着黑烟出战，倒下时才现出真身'],
	'smith.hunt6': [null, '<b>秘密</b> 新神器是什么，连做游戏的人都不知道'],
	'smith.hRead': [null, '铁匠怎么看图'],
	'smith.sword': [null, '<b>剑</b> 长长的刃，常带护手'],
	'smith.axe': [null, '<b>斧</b> 宽宽的刃，伸向一侧'],
	'smith.mace': [null, '<b>锤</b> 柄上顶着又大又沉的头'],
	'smith.spear': [null, '<b>矛</b> 长杆顶着个小尖'],
	'smith.scythe': [null, '<b>镰刀</b> 长长的弯刃挂在一侧'],
	'smith.wand': [null, '<b>魔杖</b> 一根棍子顶着个小头，或者弯成钩'],
	'smith.bow': [null, '<b>弓</b> 弯弯的弓，有弦没弦都行'],
	'smith.relic': [null, '<b>神器</b> 传说神兵，画得够像就直接领走，独一无二'],
	'smith.hMaker': [null, '制作人'],
	'smith.makerRole': [null, 'OneCraft 的作者'],
	'smith.makerBio': [null, '爱冒险，爱跑步，自学编程'],
	'smith.replay': [null, '再看一遍画法提示'],
	'smith.back': [null, '回游乐场'],
	'smith.creditsTitle': [null, '存在本机 · 致谢'],
	'smith.saved': [null, '你的武器和战绩只存在这个浏览器里。'],
	'smith.forged': ['Forged', '锻了几把'],
	'smith.fav': ['Favourite', '最爱'],
	'smith.won': ['Duels won', '胜场'],
	'smith.lost': ['Duels lost', '败场'],
	'credit.fighters': [null, '战士、铁匠铺和动作：'],
	'credit.fx': [null, '战斗特效和刀光：'],
	'credit.blades': [null, '刀剑、格挡和铁砧：'],
	'credit.steam': [null, '蒸汽：'],
	'credit.paper': [null, '纸张纹理：'],
	'credit.music': [null, '音乐：'],
	'credit.relicMusic': [null, '它的音乐：'],
	'credit.font': [null, '漫画字体：'],
	'credit.fontZhShout': [null, '中文喊话字体：'],
	'credit.fontZhText': [null, '中文正文字体：'],
	'credit.fontBy': [null, '作者'],
	'credit.buster': [null, '破坏剑出自《最终幻想 VII》，© Square Enix：粉丝致敬，与官方无关，也不盈利。它的教堂场景是为本游戏用 AI 图像生成器做的。'],
	'credit.relic2': [null, '王国之钥出自《王国之心》，© Disney 与 Square Enix：粉丝致敬，与官方无关，也不盈利。它的海岛场景是为本游戏用 AI 图像生成器做的。'],
	'credit.relic3': [null, '如意金箍棒出自《西游记》，一部成书于十六世纪、早已进入公有领域的小说。它的海底龙宫场景是为本游戏用 AI 图像生成器做的。'],
	'credit.relic4': [null, '朗基努斯之枪出自《新世纪福音战士》，© khara：粉丝致敬，与官方无关，也不盈利。它的赤海场景是为本游戏用 AI 图像生成器做的。'],
	'credit.relic5': [null, '月光棒出自《美少女战士》，© 武内直子：粉丝致敬，与官方无关，也不盈利。它的月下玫瑰园场景是为本游戏用 AI 图像生成器做的。'],

	// ---- dialogs
	'share.aria': [null, '分享这把武器'],
	'share.alt': ['The card for {name}', '「{name}」的卡片'],
	'confirm.text': ['Melt down “{name}”? Its record goes with it. This can\'t be undone.', '把「{name}」熔了？战绩也一并没了，撤销不了。'],
	'confirm.keep': ['Keep it', '留着'],
	'confirm.melt': ['Melt it down', '熔了它'],

	// ---- share card
	'card.tagline': ['craft a weapon in one stroke', '一笔造出一把武器'],
	'card.drew': ['I drew this', '我画的'],
	'card.unnamed': ['Unnamed', '无名'],
	'card.relic': ['Relic', '神器'],
	'card.of': ['{kind} of {mats}', '{mats}制的{kind}'],
	'card.record': ['Record {w}W – {l}L', '战绩 {w}胜 – {l}负'],
	'share.text': ['I crafted this weapon in one stroke.', '我一笔画出了这把武器。'],
};

// ----------------------------------------------------- names by key ---

// Chinese names for what the rules files own by key. English comes from the
// rules files themselves.
const ZH = {
	type: { sword: '剑', axe: '斧头', blunt: '重锤', spear: '长矛', scythe: '镰刀', staff: '魔杖', bow: '弓', gun: '枪', oddity: '怪玩意儿' },
	typeA: { sword: '一把剑', axe: '一把斧头', blunt: '一把重锤', spear: '一杆长矛', scythe: '一把镰刀', staff: '一根魔杖', bow: '一张弓', gun: '一把枪', oddity: '一个怪玩意儿' },
	typeStyle: { sword: '唰唰挥砍', axe: '咔咔猛劈', blunt: '轰轰重砸', spear: '嗖嗖突刺', scythe: '勾魂收割', staff: '甩魔法弹', bow: '嗖嗖射箭', gun: '突突开火', oddity: '乱挥一气' },
	verb: { 'SLASH!': '唰！', 'CHOP!': '咔嚓！', 'SMASH!': '轰！', 'THRUST!': '嗖！', 'HOOK!': '勾！', 'ZAP!': '啪！', 'TWANG!': '嘣！', 'BANG!': '砰！', 'WHAT?!': '啥？！', 'BRAVER!': '勇者斩！', 'RAGNAROK!': '诸神黄昏！', 'GROW!': '长！长！长！', 'LONGINUS!': '朗基努斯！', 'MOON HEALING!': '月光治愈！' },
	trait: { frostbite: '冰霜', fiery: '烈焰', venom: '剧毒', storm: '唤雷', keen: '锋利', lucky: '幸运', swift: '迅捷', heavy: '沉重', vampiric: '吸血', berserk: '狂暴', tempered: '淬钢', glass: '玻璃刃' },
	traitKind: { Element: '元素', Edge: '锋刃', Fortune: '运气', Tempo: '节奏', Force: '蛮力', Curse: '诅咒', Fury: '狂怒', Steel: '钢铁', Gamble: '赌一把' },
	blurb: {
		frostbite: '命中会让对手手脚发僵，出手变慢。叠够三层，直接冻成冰雕。',
		fiery: '命中会点着对手，挨一下能烧好几秒。',
		venom: '命中带毒，最多叠三层，对手嘀嗒嘀嗒地掉血。',
		storm: '偶尔引下一道闪电，那一击多一半伤害。超过 100% 时可连劈两道。格挡稍差。',
		keen: '刃更锋利：每一击伤害更高。别的啥也不变。',
		lucky: '手气爆棚，暴击多得多。',
		swift: '挥得快多了，就是格挡差一点。',
		heavy: '一击可能把对手打得踉跄，打断他出招。挥得稍慢。',
		vampiric: '命中就回血，就是开局血少些。',
		berserk: '你伤得越重，打得越狠。格挡更差。',
		tempered: '百炼钢：血厚、会挡、不容易裂。',
		glass: '伤害暴涨，但开局血少、裂得也快。',
	},
	liquid: { snowmelt: '雪水', dragonOil: '龙油', nightshade: '颠茄汁', stormwater: '雷暴水', whetOil: '磨刀油', cloverDew: '三叶草露', quicksilver: '水银', moltenLead: '熔铅', bloodWine: '血酒', wolfBile: '狼胆汁', forgeBrine: '锻炉盐水', crystalBrine: '水晶盐水' },
	material: { iron: '铁', bronze: '青铜', gold: '黄金', obsidian: '黑曜石', bone: '骨头', oak: '橡木', diamond: '钻石', ruby: '红宝石', sapphire: '蓝宝石', darksteel: '暗钢', worldtree: '世界树木', meteorgold: '陨星白金' },
	note: {
		iron: '再怎么揍都扛得住。', bronze: '砸起人来最狠。', gold: '又重又软，但法术最爱黏着它。', obsidian: '刃口贼锋利，就是裂得快。',
		bone: '轻巧好抓握，寒气特别爱它。', oak: '轻如羽毛，招架起来像根齐眉棍。', diamond: '天下最硬的刃，几乎不会钝。', ruby: '握在手里烫烫的，一砸就是一锤。',
		sapphire: '冰冷通透，法术哗哗往外流。', darksteel: '几乎打不坏，也沉得要命。', worldtree: '握在手里是活的：快，还满是魔力。', meteorgold: '天上掉下来的：走运、锋利，还软软的。',
	},
	rarity: { common: '普通', rare: '稀有', legendary: '传说', unique: '独一无二' },
	blessing: { whetstone: '磨刀石', featherweight: '羽毛轻', ironWill: '钢铁意志', hawkEye: '鹰眼', riposte: '反击', secondWind: '第二口气', thorns: '荆棘', reckless: '鲁莽' },
	blesser: { priest: '牧师', nun: '修女', devil: '恶魔', divine: '神明', hercules: '大力神', angel: '天使' },
	wielder: { knight: '布兰诺克爵士', duelist: '薇丝娜', brute: '奥格', mystic: '伊尔莎', monk: '佩尔修士' },
	role: { knight: '骑士', duelist: '剑客', brute: '莽汉', mystic: '秘法师', monk: '武僧' },
	oddity: { buster: '破坏剑', kingdomKey: '王国之钥', ruyi: '如意金箍棒', longinus: '朗基努斯之枪', moonStick: '月光棒' },
	preset: { 'Old Reliable': '老伙计', 'Woodsman’s Regret': '樵夫的后悔', 'Knuckle Moon': '指节月亮', 'Long Goodbye': '漫长的告别', 'The Wobble': '晃晃' },
	bonus: { wildArc: '狂野弧线', quickWobble: '抖得飞快', sturdy: '莫名结实', jinx: '衰神附体' },
	aspect: { power: '威力', crit: '暴击', durability: '耐久', block: '格挡', speed: '速度', magic: '魔力', weight: '重量', reach: '攻距' },
	part: { head: '头部', haft: '杆身', grip: '握把', shape: '形状' },
	partBow: { head: '弦', haft: '弓身', grip: '握把' },
	status: { frozen: '冻住', burning: '着火', poisoned: '中毒', staggered: '踉跄', thorns: '被荆棘扎', 'struck by lightning': '被雷劈', 'second wind': '回血', cracked: '裂了' },
};

export function t(key, vars = {}) {
	const row = STRINGS[key];
	if (!row) return key;
	// Chinese, else English (static keys have no English here: the HTML has it).
	const s = (lang === 'zh' ? row[1] : row[0]) ?? row[0] ?? row[1];
	return s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] ?? m));
}

// Comic sound words for the arena: several per kind, one picked at random
// (never the same twice in a row) so repeats feel fresh. [English, Chinese].
const WORDS = {
	'hit.sword': [['SLASH!', 'SHING!', 'SWISH!'], ['唰！', '嚓！', '嗖嗖！']],
	'hit.axe': [['CHOP!', 'THWACK!', 'CRUNCH!'], ['咔嚓！', '劈！', '咔！']],
	'hit.blunt': [['SMASH!', 'BONK!', 'WHAM!', 'KRAK!'], ['轰！', '咚！', '砰！', '哐！']],
	'hit.spear': [['THRUST!', 'STAB!', 'POKE!'], ['嗖！', '扎！', '戳！']],
	'hit.scythe': [['REAP!', 'HOOK!', 'SWOOSH!'], ['割！', '勾！', '呼——']],
	'hit.staff': [['ZAP!', 'FWOOM!', 'KAPOW!'], ['啪！', '轰！', '嘭！']],
	'hit.bow': [['TWANG!', 'THWIP!', 'FWIP!'], ['嘣！', '嗖！', '啪！']],
	'hit.gun': [['BANG!', 'POW!', 'PEW!'], ['砰！', '啪！', '碰！']],
	crit: [['KRAKOOM!!', 'CRITICAL!!'], ['暴击！！', '会心一击！！']],
	block: [['CLANG!', 'TONK!'], ['铛！', '当！']],
	parry: [['PARRY!', 'DEFLECT!'], ['招架！', '格开！']],
	thrown: [['thrown off', 'shoved back'], ['被震开', '被推开']],
	miss: [['WHIFF!', 'MISS!'], ['落空！', '挥空！']],
	dodge: [['DODGE!', 'EVADED!'], ['闪！', '躲开啦！']],
	stagger: [['STAGGER!', 'STUNNED!'], ['踉跄！', '晕了！']],
	frozen: [['FROZEN!', 'STUNNED!'], ['冻住了！', '冻成冰棍！']],
	poison: [['POISONED!', 'YUCK!'], ['中毒！', '毒到了！']],
	burn: [['BURN!', 'FLAMBE!'], ['着火啦！', '烫烫烫！']],
	lightning: [['ZZZAP!', 'BZZT!'], ['电到了！', '滋啦！']],
	thorns: [['OUCH! THORNS!', 'OUCH!'], ['扎手！', '哎哟！扎手！']],
	wind: [['SECOND WIND!'], ['缓过气来！']],
	lifesteal: [['SLURP!', 'GULP!'], ['吸血！', '咕嘟！']],
	crack: [['CRACK!', 'KRRK!'], ['裂了！', '咔啦！']],
	ko: [['K.O.!!'], ['K.O.！！']],
	time: [['TIME UP!'], ['时间到！']],
	poke: [['POKE!', 'BOP!'], ['戳！', '敲！']],
	// The crowd's speech bubbles, by what just happened.
	'crowd.start': [['Fight! Fight!', 'Here we go!', 'Place your bets!'], ['打起来！', '开打开打！', '买定离手！']],
	'crowd.ultimate': [["HE'S DOING IT!", 'BRAVER!!', 'Oh no. Oh YES!', "That's the big one!"], ['来了来了大招！', '这一下要飞天！', '高能预警！', '要放大了！']],
	'crowd.crit': [["That'll leave a mark!", 'Did you SEE that?!', 'Right in the feelings!'], ['哇！这下真疼！', '看见没看见没！', '这一下扎心了！']],
	'crowd.parry': [['Nice block!', 'Textbook!', 'Not today, pal!'], ['漂亮！接住了！', '教科书级别！', '想得美！']],
	'crowd.comeback': [["Don't count them out!", 'Comeback time!', 'Never give up!'], ['别急着下注！', '反杀来了！', '绝地翻盘？！']],
	'crowd.streak': [['My nan swings better!', 'Hit something. Anything!', 'Is it even switched on?'], ['我奶奶都比你准！', '打空气呢？', '瞄准了再打啊！']],
	'crowd.burn': [['Someone get water!', 'Hot hot hot!'], ['着火了快拿水！', '烫烫烫！有人吗！']],
	'crowd.freeze': [['Ice lolly!', 'Brrr, chilly!'], ['冻成冰棍啦！', '好冷好冷！']],
	'crowd.poison': [["Eww, what's in that?!", "That's not wine!"], ['这是啥毒啊！', '中毒了中毒了！']],
	'crowd.nearKo': [['Finish him!', 'One more!', "He's wobbling!"], ['送他上路！', '再来一下！', '快撑不住啦！']],
	'crowd.ko': [["It's over!", 'Down he goes!'], ['倒啦倒啦！', '结束啦！']],
	'crowd.win': [['Champion!', 'Encore! Encore!', 'We love you!'], ['冠军！冠军！', '再来一场！', '好耶！']],
	'crowd.lose': [['Boo! Boo!', 'Better luck next time!', 'Aww...'], ['嘘——', '下次加油！', '哎呀呀…']],
};
const lastWord = {};
export function word(key) {
	const list = WORDS[key]?.[lang === 'zh' ? 1 : 0] || WORDS[key]?.[0] || [key];
	let w = list[Math.floor(Math.random() * list.length)];
	if (list.length > 1 && w === lastWord[key]) w = list[(list.indexOf(w) + 1) % list.length];
	return (lastWord[key] = w);
}

// English from the rules file, or the Chinese here.
export const tr = (group, key, fallback = key) => (lang === 'zh' && ZH[group]?.[key]) || fallback;

const article = (word) => (/^[aeiou]/i.test(word) ? 'an' : 'a');
const EN_ASPECT = { weight: 'Weight', reach: 'Reach' };

export const nm = {
	type: (k) => tr('type', k, TYPES[k]?.label ?? k),
	// "a sword" / "an axe" (lower: for the smith's shout), "一把剑".
	typeA: (k, lower = false) => {
		if (lang === 'zh' && ZH.typeA[k]) return ZH.typeA[k];
		const l = TYPES[k]?.label ?? k;
		const s = lower ? l.toLowerCase() : l;
		return `${article(s)} ${s}`;
	},
	typeStyle: (k) => tr('typeStyle', k, TYPES[k]?.style ?? ''),
	verb: (v) => tr('verb', v, v),
	trait: (k) => tr('trait', k, TRAITS[k]?.label ?? k),
	traitKind: (k) => tr('traitKind', TRAITS[k]?.kind, TRAITS[k]?.kind ?? ''),
	blurb: (k) => tr('blurb', k, TRAIT_BLURB[k] || ''),
	liquid: (k) => tr('liquid', k, LIQUIDS[k]?.label ?? k),
	material: (k) => tr('material', k, MATERIALS[k]?.label ?? k),
	note: (k) => tr('note', k, MATERIALS[k]?.note ?? ''),
	// 'unique' is the "1 of 1" badge.
	rarity: (k) => tr('rarity', k, k === 'unique' ? '1 of 1' : RARITY[k]?.label ?? k),
	blessing: (k) => tr('blessing', k, BLESSINGS[k]?.label ?? k),
	blesser: (k) => tr('blesser', k, BLESSERS[k]?.label ?? k),
	wielder: (k) => tr('wielder', k, WIELDERS[k]?.label ?? k),
	role: (k) => tr('role', k, WIELDERS[k]?.role ?? k),
	oddity: (k, fallback) => tr('oddity', k, fallback ?? ODDITIES[k]?.name ?? k),
	bonus: (k) => tr('bonus', k, ODDITY_BONUSES[k]?.label ?? k),
	aspect: (k) => tr('aspect', k, ASPECTS[k]?.label ?? EN_ASPECT[k] ?? k),
	// A bow's head is its string and its haft its body.
	part: (k, type = null) => (type === 'bow' ? tr('partBow', k, { head: 'string', haft: 'body', grip: 'grip' }[k] ?? k) : tr('part', k, k)),
	status: (k) => tr('status', k, k),
	// A weapon's display name: relics and the house's weapons have translated
	// names; one you named yourself is shown as you wrote it.
	weapon: (w) => {
		if (w?.oddity) return nm.oddity(w.oddity, w.name);
		const preset = tr('preset', w?.name, null);
		if (preset) return preset;
		if (lang === 'zh' && w?.name && !w.customName) return zhGeneratedName(w.name) ?? w.name;
		return w?.name;
	},
};

// ------------------------------------------------- static page text ---

// Every element with data-i18n (text), data-i18n-html (markup, ours),
// data-i18n-aria, data-i18n-title or data-i18n-placeholder. The English
// already in the page is kept the first time, so switching back restores it.
const KINDS = [
	['data-i18n', 'i18nEn', (el) => el.textContent, (el, v) => { el.textContent = v; }],
	['data-i18n-html', 'i18nHtmlEn', (el) => el.innerHTML, (el, v) => { el.innerHTML = v; }],
	['data-i18n-aria', 'i18nAriaEn', (el) => el.getAttribute('aria-label') ?? '', (el, v) => el.setAttribute('aria-label', v)],
	['data-i18n-title', 'i18nTitleEn', (el) => el.getAttribute('title') ?? '', (el, v) => el.setAttribute('title', v)],
	['data-i18n-placeholder', 'i18nPlaceholderEn', (el) => el.getAttribute('placeholder') ?? '', (el, v) => el.setAttribute('placeholder', v)],
];

export function applyStatic(root = document) {
	document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
	for (const [attr, store, get, set] of KINDS) {
		for (const el of root.querySelectorAll(`[${attr}]`)) {
			if (el.dataset[store] === undefined) el.dataset[store] = get(el);
			const key = el.getAttribute(attr);
			const row = STRINGS[key];
			set(el, lang === 'zh' && row?.[1] != null ? row[1] : row?.[0] ?? el.dataset[store]);
		}
	}
}

// ------------------------------------------------ rules, in Chinese ---

const pct = (x) => `${Math.round(Math.abs(x) * 100)}%`;

// The rules' pros and cons for an effect bag, in the current language.
export function describeL(fx, potency = 1) {
	if (lang !== 'zh') return describe(fx, potency);
	const pros = [], cons = [];
	const say = (good, text) => (good ? pros : cons).push(text);
	const sign = (x) => (x > 0 ? '+' : '−');
	if (fx.element === 'frost') pros.push(`命中会冻人：每层让对手慢 12%，叠满 3 层冻住 ${(0.9 + 0.3 * potency).toFixed(1)} 秒`);
	if (fx.element === 'burn') pros.push(`命中点着对手：每秒 ${(1.6 * potency).toFixed(1)} 点伤害，烧 3 秒`);
	if (fx.element === 'venom') pros.push(`命中下毒，最多叠 3 层：每层每秒 ${(0.6 * potency).toFixed(1)} 点伤害，持续 5 秒`);
	if (fx.storm) pros.push(fx.storm > 1 ? `有 ${pct(fx.storm)} 几率引下闪电，那一击多 50% 伤害（超过 100% 还可能再劈一道）` : `有 ${pct(fx.storm)} 几率引下闪电，那一击多 50% 伤害`);
	if (fx.dmgMul && fx.dmgMul !== 1) say(fx.dmgMul > 1, `每击伤害 ${sign(fx.dmgMul - 1)}${pct(fx.dmgMul - 1)}`);
	if (fx.rateMul && fx.rateMul !== 1) say(fx.rateMul > 1, fx.rateMul > 1 ? `攻速 +${pct(fx.rateMul - 1)}` : `出手慢 ${pct(1 - fx.rateMul)}`);
	if (fx.critAdd) say(fx.critAdd > 0, `暴击率 ${sign(fx.critAdd)}${pct(fx.critAdd)}`);
	if (fx.blockAdd) say(fx.blockAdd > 0, `格挡率 ${sign(fx.blockAdd)}${pct(fx.blockAdd)}`);
	if (fx.dodgeAdd) say(fx.dodgeAdd > 0, `闪避 +${pct(fx.dodgeAdd)}`);
	if (fx.missMul && fx.missMul !== 1) say(fx.missMul < 1, fx.missMul < 1 ? `少挥空 ${pct(1 - fx.missMul)}` : `多挥空 ${pct(fx.missMul - 1)}`);
	if (fx.staggerAdd) pros.push(`${pct(fx.staggerAdd)} 几率把对手打得踉跄，打断他出招`);
	if (fx.lifesteal) pros.push(`${pct(fx.lifesteal)} 的伤害转成自己的血`);
	if (fx.thorns) pros.push(`挨的伤害反弹 ${pct(fx.thorns)}`);
	if (fx.counter) pros.push(`被打时有 ${pct(fx.counter)} 几率反手一击`);
	if (fx.secondWind) pros.push('每场一次：血量跌破 30% 时回 17%');
	if (fx.berserk) pros.push(`血越少越凶：最多 +${pct(fx.berserk)} 伤害`);
	if (fx.potencyMul && fx.potencyMul !== 1) say(fx.potencyMul > 1, `淬火力量 ×${fx.potencyMul.toFixed(2)}`);
	if (fx.massMul && fx.massMul !== 1) if (fx.massMul < 1) { pros.push(`轻了 ${pct(1 - fx.massMul)}，挥得更快`); cons.push('轻武器打得软一点'); }
	if (fx.hpAdd) say(fx.hpAdd > 0, `血量 ${sign(fx.hpAdd)}${Math.abs(Math.round(fx.hpAdd))}`);
	if (fx.toughMul && fx.toughMul !== 1) say(fx.toughMul > 1, fx.toughMul > 1 ? `多撑 ${pct(fx.toughMul - 1)} 才裂` : `裂得快 ${pct(1 - fx.toughMul)}`);
	return { pros, cons };
}

// A pure build's peak and what it gives up, in the current language.
export function pureTextL(key) {
	const base = pureText(key);
	if (lang !== 'zh') return base;
	const m = MATERIALS[key] || MATERIALS.iron;
	// const peak = {
	// 	power: '砸得更狠，伤害 +25%', crit: '招招暴击（直到裂开）', durability: '永远不裂',
	// 	block: '能挡下三成多的攻击', speed: '挥得快一半', magic: '淬火运气翻三倍，力量 ×1.6',
	// }[m.signature];
	const peak = {
		oak: '五分之一的命中会连出两击；迅捷淬火强一半',
		worldtree: '元素伤害更高，还会缓缓为你疗伤',
		ruby: '火焰、狂暴、吸血的效果更强；没有淬火时，命中也会留下轻微灼伤',
		// sapphire: '霜冻与风暴积累得快一倍',
		sapphire: '霜冻与风暴积累得快一倍，冻结时长不再衰减，唤雷可连劈两次',
		gold: '淬火必定生效，幸运大幅增强；没淬火时，三次攻击有一次会落空',
		meteorgold: '每第三次命中引来陨石：伤害 +50%，无法格挡',
		bone: '霜冻与吸血更强，每次命中回复伤害的五分之一',
		obsidian: '暴击会让对手流血；剧毒与锋利更强；仍然裂得早',
		diamond: '每第十二击必定暴击（但这一击可以被挡或被招架）',
		bronze: '被格挡时仍打出 80% 伤害，更容易打出踉跄',
		iron: '永不裂开，不会被打出踉跄',
		darksteel: '每次格挡都让攻击者踉跄，并让其武器多磨损一倍',
	}[key] || '';
	const lost = Object.keys(ASPECTS).filter((k) => k !== m.signature && m.rating[k] <= 2).map((k) => nm.aspect(k));
	return { peak, lost };
}

// A fight event as { icon, text } for the log, in the current language.
export function describeEventL(e, names) {
	if (lang !== 'zh') return describeEvent(e, names);
	switch (e.kind) {
		case 'hit': {
			const n = names[e.by];
			const text = e.counter ? `${n}反手一击，${e.dmg} 点！` : e.crit ? `${n}暴击！${e.dmg} 点！` : `${n}命中，${e.dmg} 点`;
			return { icon: e.crit ? '✶' : e.counter ? '↺' : '⚔', text: `${text}${e.blocked ? '（被挡掉一半）' : ''}` };
		}
		case 'miss': return { icon: '·', text: e.dodged ? `${names[1 - e.by]}闪开了` : `${names[e.by]}挥了个空` };
		case 'meteor': return { icon: '☄', text: `陨石砸向${names[e.on]}！` };
		case 'parry': return { icon: '⚔', text: `${names[e.on]}招架住了${names[e.by]}！` };
		case 'poke': return { icon: '➝', text: `${names[e.by]}把对手逼退` };
		case 'shot': return { icon: '➶', text: `${names[e.by]}${{ arrow: '射出一箭', bolt: '甩出一发魔法弹', bullet: '开火了' }[e.shot] || '发射了'}` };
		case 'status': {
			const n = names[e.on];
			const map = {
				frozen: ['❄', `${n}被冻成冰块！`],
				chilled: ['❄', `${n}冻得一哆嗦（${e.stacks}/3）`],
				burning: ['🔥', `${n}着火了`],
				poisoned: ['☠', `${n}中毒 ×${e.stacks}`],
				staggered: ['✺', `${n}踉跄了一下`],
				bleeding: ['✺', `${n}在流血`],
				thorns: ['✳', `${n}被荆棘扎了 ${e.amount} 点`],
				'struck by lightning': ['ϟ', `闪电劈中${n}，${e.amount} 点`],
				'second wind': ['❀', `${n}缓过一口气`],
				cracked: ['✕', `${n}的武器裂了！伤害降 40%`],
			};
			const [icon, text] = map[e.status] || ['·', `${n}：${e.status}`];
			return { icon, text };
		}
		case 'ko': return { icon: '★', text: e.timeout ? `时间到！${names[e.winner]}按点数获胜` : `${names[1 - e.winner]}倒下了。${names[e.winner]}获胜！` };
		default: return { icon: '·', text: '' };
	}
}

// Random weapon names in Chinese: word lists in the same order as the rules'
// English ones (NAME_FIRST / NAME_NOUN / NAME_TRAIT), so a name made in
// English reads the same in Chinese: "Pointer of Embers" is 余烬之指.
const ZH_FIRST = ['老旧的', '阴沉的', '优雅的', '骑士风的', '小小的', '妈妈牌的', '歪歪扭扭的', '很有礼貌的', '饿扁了的', '安安静静的', '末代的', '走运的', '生锈的', '神圣的'];
const EN_FIRST = ['Old', 'Grim', 'Lady', 'Sir', 'Little', 'Mother', 'Crooked', 'Polite', 'Hungry', 'Quiet', 'Last', 'Lucky', 'Rusty', 'Saint'];
const ZH_NOUN = {
	sword: ['细针', '誓约', '寡妇', '耳语', '锋刃', '誓言'],
	axe: ['树桩', '劈柴王', '大胡子', '后悔药', '砍刀', '小斧'],
	blunt: ['指节', '大疙瘩', '咚咚', '月亮', '大萝卜', '铜锣'],
	spear: ['长臂', '别离', '荆刺', '长枪', '指', '苍鹭'],
	scythe: ['收成', '弯月', '死神', '钩子', '镰刀', '清算'],
	staff: ['魔杖', '小棍', '树枝', '聚能棒', '权杖', '火花'],
	bow: ['弓', '长弓', '反曲弓', '弧月', '弓弦', '飞羽'],
	gun: ['枪', '爆破枪', '轰隆筒', '火枪', '手枪', '雷霆'],
	oddity: ['玩意儿', '晃晃', '啥东西', '涂鸦', '谜题', '面条'],
};
const EN_NOUN = {
	sword: ['Needle', 'Promise', 'Widow', 'Whisper', 'Edge', 'Oath'],
	axe: ['Stump', 'Splitter', 'Beard', 'Regret', 'Chopper', 'Hatchet'],
	blunt: ['Knuckle', 'Lump', 'Thud', 'Moon', 'Turnip', 'Gong'],
	spear: ['Reach', 'Goodbye', 'Thorn', 'Pike', 'Pointer', 'Heron'],
	scythe: ['Harvest', 'Crescent', 'Reaper', 'Hook', 'Sickle', 'Reckoning'],
	staff: ['Wand', 'Rod', 'Twig', 'Focus', 'Sceptre', 'Spark'],
	bow: ['Bow', 'Longbow', 'Recurve', 'Arc', 'String', 'Fletch'],
	gun: ['Gun', 'Blaster', 'Boomstick', 'Musket', 'Pistol', 'Thunder'],
	oddity: ['Thing', 'Wobble', 'Whatsit', 'Doodle', 'Riddle', 'Noodle'],
};
const ZH_TRAIT = {
	frostbite: '寒冬', fiery: '余烬', venom: '颠茄', storm: '雷鸣', keen: '锋芒', lucky: '好运',
	swift: '疾风', heavy: '铁砧', vampiric: '暗夜', berserk: '狂怒', tempered: '熔炉', glass: '碎片',
};
const EN_TRAIT = {
	frostbite: 'of Winter', fiery: 'of Embers', venom: 'of Nightshade', storm: 'of Thunder', keen: 'of Edges', lucky: 'of Fortune',
	swift: 'of the Wind', heavy: 'of the Anvil', vampiric: 'of the Night', berserk: 'of Rage', tempered: 'of the Forge', glass: 'of Shards',
};
// A name the game made in English ("Wand of Shards", "The Rusty Needle"), in
// Chinese. null for anything else, so a name the player typed is never touched.
function zhGeneratedName(name) {
	const noun = (word) => {
		for (const k of Object.keys(EN_NOUN)) { const i = EN_NOUN[k].indexOf(word); if (i >= 0) return ZH_NOUN[k][i]; }
		return null;
	};
	const first = (word) => { const i = EN_FIRST.indexOf(word); return i >= 0 ? ZH_FIRST[i] : null; };
	let m = /^(\w+) (of (?:the )?\w+)$/.exec(name);
	if (m) {
		const key = Object.keys(EN_TRAIT).find((k) => EN_TRAIT[k] === m[2]), n = noun(m[1]);
		if (key && n) return `${ZH_TRAIT[key]}之${n}`;
	}
	m = /^The (\w+) (\w+)$/.exec(name);
	if (m && first(m[1]) && noun(m[2])) return `那把${first(m[1])}${noun(m[2])}`;
	m = /^(\w+) (\w+)$/.exec(name);
	if (m && first(m[1]) && noun(m[2])) return `${first(m[1])}${noun(m[2])}`;
	return null;
}
export function randomNameL(type, trait, rng = Math.random) {
	if (lang !== 'zh') return randomName(type, trait, rng);
	const noun = pick(ZH_NOUN[type] || ZH_NOUN.oddity, rng);
	const r = rng();
	if (r < 0.4) return `${pick(ZH_FIRST, rng)}${noun}`;
	if (r < 0.75 && trait && ZH_TRAIT[trait]) return `${ZH_TRAIT[trait]}之${noun}`;
	return `那把${pick(ZH_FIRST, rng)}${noun}`;
}
