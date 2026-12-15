/* OneCraft result-screen summary line. Pure: no DOM, no i18n lookups.
   The caller passes already-localised weapon and fighter names.

   finishOf(fight, events?)  how the duel ended -> { main, flags }
   fightSummary({...})       -> { headline, line }
     headline  the main sentence (weapon first, then fighter / time / hp)
     line      optional short second clause ('' when there is none)

   Perspective: weapon / fighter are the PLAYER's (side 0), foeWeapon /
   foeFighter the opponent's. hp is the WINNER's remaining hp (so on a loss
   it is the foe's), maxHp the winner's max. Placeholders: {weapon} {foe}
   {fighter} {foeFighter} {s} {hp}. A template is only picked when every
   placeholder it uses has a value, so missing fighter names or hp simply
   select a plainer sentence. */

const HEAVY_SHARE = 0.3; // a single blow worth this much of the loser's max hp
const QUICK = 8, LONG = 45, FLAWLESS = 0.9, CLOSE = 0.15;
const KILL_ORDER = ['ultimate', 'signature', 'thorns', 'lightning', 'burn', 'poison', 'counter', 'frozen', 'stagger', 'broke', 'crit', 'heavy'];

/* fight: createFight state (f.f[], f.time, f.winner, f.over). events: every
   event of the duel in order (the caller must accumulate stepFight output;
   fight.events only holds the last step). Falls back to fight.events. */
export function finishOf(fight, events) {
	const ev = (events && events.length ? events : fight.events) || [];
	const win = fight.winner;
	const lose = 1 - win;
	const w = fight.f?.[win], l = fight.f?.[lose];
	const flags = [];
	const add = (x) => { if (!flags.includes(x)) flags.push(x); };
	const ko = [...ev].reverse().find((e) => e.kind === 'ko');
	const koTime = ko ? ko.time : fight.time;
	if (ko?.timeout) add('timeout');
	else {
		const koIdx = ko ? ev.lastIndexOf(ko) : ev.length;
		const prev = ev[koIdx - 1];
		const recent = (kind, pred, span) => ev.some((e) => e.kind === kind && koTime - e.time <= span && (!pred || pred(e)));
		// ko is emitted straight after the blow / thorns / arc that caused it.
		const direct = prev && koTime - prev.time < 0.05 ? prev : null;
		if (direct?.kind === 'hit' && direct.by === win) {
			if (direct.cin) add('ultimate');
			if (direct.sig) add(ev.some((e) => e.cin) ? 'ultimate' : 'signature');
			if (direct.counter) add('counter');
			if (direct.crit && !direct.sig) add('crit');
			if (l && direct.dmg >= l.maxHp * HEAVY_SHARE && !direct.sig) add('heavy');
		} else if (direct?.kind === 'status' && direct.status === 'thorns') add('thorns');
		else if (direct?.kind === 'status' && direct.status === 'struck by lightning') add('lightning');
		else {
			// Died to a damage-over-time tick: whichever was applied last.
			const dots = ev.filter((e) => e.kind === 'status' && e.on === lose && (e.status === 'burning' || e.status === 'poisoned'));
			const last = dots[dots.length - 1];
			if (last) add(last.status === 'burning' ? 'burn' : 'poison');
		}
		if (recent('parry', (e) => e.on === win, 2)) add('counter');
		if (recent('status', (e) => e.on === lose && e.status === 'frozen', 1.4)) add('frozen');
		if (recent('status', (e) => e.on === lose && e.status === 'staggered', 0.9)) add('stagger');
		if (ev.some((e) => e.kind === 'status' && e.on === lose && e.status === 'cracked')) add('broke');
	}
	const ratio = w && w.maxHp ? w.hp / w.maxHp : 1;
	const t = fight.time || 0;
	const state = [];
	if (ratio >= FLAWLESS) state.push('flawless');
	if (ratio < CLOSE) state.push('close');
	if (t < QUICK) state.push('quick');
	if (t > LONG) state.push('long');
	for (const s of state) add(s);
	// timeout wins over any kill cause; otherwise the most dramatic.
	let main = flags.includes('timeout') ? 'timeout' : KILL_ORDER.find((k) => flags.includes(k));
	if (!main) main = state[0] || 'hit';
	return { main, flags };
}

// ---- seeded pick -----------------------------------------------------------
function hash(n) { let h = (n ^ 0x9e3779b9) >>> 0; h = Math.imul(h ^ (h >>> 16), 0x85ebca6b); h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35); return (h ^ (h >>> 16)) >>> 0; }
function rand01(rng, salt) {
	if (typeof rng === 'function') return rng();
	const n = Number.isFinite(rng) ? Math.floor(rng) : 1;
	return hash(n + salt * 7919) / 4294967296;
}

// ---- sentences: [en, zh]. win = the player won; loss = the foe won. -------
// {weapon} is the player's, {foe} the opponent's.
export const SUMMARY = {
	ultimate: {
		win: [
			['{weapon} pulled out the big one. One ultimate, one bout.', '「{weapon}」祭出压箱底的大招，一击定音。'],
			['A single ultimate from {weapon}, and {foe} never got back up.', '一发大招，「{foe}」再没爬起来，「{weapon}」干净利落。'],
			['{weapon} saved its best for last, and it was plenty.', '「{weapon}」把最好的留到最后，果然够狠。'],
			['The cut-in said it all: {weapon} ended it with an ultimate.', '大招特写一出，这局就是「{weapon}」的了。'],
			['{fighter} let {weapon} off the leash. Ultimate. Curtain.', '{fighter}放开「{weapon}」，终极一击，落幕。'],
		],
		loss: [
			['{foe} unleashed its ultimate and {weapon} never saw it coming.', '「{foe}」一记大招拍下来，「{weapon}」连反应都没来得及。'],
			['That ultimate from {foe} was the end of {weapon}. Brutal.', '「{foe}」的大招结结实实，「{weapon}」没扛住。'],
			['{foe} kept its big move for the finish. {weapon} paid for it.', '「{foe}」把大招留到最后，「{weapon}」吃了个透。'],
			['One ultimate, and {foe} took the bout from {weapon}.', '一发大招，「{foe}」就从「{weapon}」手里抢走了胜局。'],
			['{foeFighter} cut loose with {foe}. {weapon} was in the way.', '{foeFighter}放出「{foe}」的大招，「{weapon}」正好挡在前面。'],
		],
	},
	signature: {
		win: [
			['{weapon} landed its signature move and that was that.', '「{weapon}」的招牌技一出手，这局就定了。'],
			['{foe} had no answer to the signature strike from {weapon}.', '「{weapon}」的招牌一击，「{foe}」接不住。'],
			['{weapon} did what it does best, right on time.', '「{weapon}」使出看家本领，时机刚刚好。'],
			['A clean signature blow from {weapon} closed the bout in {s} s.', '「{weapon}」招牌一击干脆收尾，{s} 秒搞定。'],
			['{fighter} played the signature card with {weapon}. Winner.', '{fighter}打出「{weapon}」的招牌牌，赢了。'],
		],
		loss: [
			['{foe} landed its signature move. {weapon} had nothing for it.', '「{foe}」招牌技命中，「{weapon}」毫无办法。'],
			['The signature strike from {foe} settled it against {weapon}.', '「{foe}」一记招牌技，「{weapon}」就这么输了。'],
			['{foe} did its party trick, and {weapon} was the audience.', '「{foe}」亮出拿手好戏，「{weapon}」只能当观众。'],
			['{weapon} fell to the signature blow of {foe}.', '「{weapon}」倒在了「{foe}」的招牌一击下。'],
			['{foeFighter} found the moment for {foe}\'s signature. That was it.', '{foeFighter}抓准时机放出「{foe}」的招牌技，一锤定音。'],
		],
	},
	crit: {
		win: [
			['{weapon} found the gap and landed a critical hit. Done.', '「{weapon}」瞅准破绽，一记暴击，收工。'],
			['A lucky crit from {weapon} finished {foe} off.', '「{weapon}」一记暴击，把「{foe}」送走了。'],
			['{weapon} struck right on the weak spot. Critical.', '「{weapon}」正中要害，暴击！'],
			['One perfect crit, and {weapon} walked away with the bout.', '一记漂亮的暴击，「{weapon}」把胜局收入囊中。'],
			['{fighter} aimed {weapon} true. Crit, KO, next.', '{fighter}把「{weapon}」递得又准又狠，暴击，倒地，下一位。'],
		],
		loss: [
			['A critical hit from {foe} ended {weapon}\'s run.', '「{foe}」一记暴击，「{weapon}」到此为止。'],
			['{foe} found the weak spot, and {weapon} felt it.', '「{foe}」打中了要害，「{weapon}」疼在心里。'],
			['One crit from {foe} was all it took against {weapon}.', '「{foe}」一记暴击，就够对付「{weapon}」了。'],
			['{weapon} was doing fine until the crit from {foe}.', '「{weapon}」本来打得不错，直到挨了「{foe}」那一记暴击。'],
			['{foeFighter} got a crit out of {foe}. Unlucky for {weapon}.', '{foeFighter}的「{foe}」打出暴击，「{weapon}」运气差了点。'],
		],
	},
	heavy: {
		win: [
			['{weapon} came down like a falling anvil. {foe} did not enjoy it.', '「{weapon}」像铁砧一样砸下来，「{foe}」可吃不消。'],
			['One heavy blow from {weapon} knocked the fight out of {foe}.', '「{weapon}」重重一击，把「{foe}」的斗志都砸没了。'],
			['{weapon} hit hard enough to be heard in the next town.', '「{weapon}」这一下重得隔壁镇都听得见。'],
			['A thunderous strike from {weapon} closed the bout.', '「{weapon}」一记重锤，轰然收场。'],
			['{fighter} swung {weapon} with everything. It was enough.', '{fighter}使出浑身力气抡起「{weapon}」，够了。'],
		],
		loss: [
			['{foe} hit {weapon} like a falling anvil.', '「{foe}」一下砸在「{weapon}」身上，像铁砧落地。'],
			['One heavy blow from {foe} flattened {weapon}.', '「{foe}」一记重击，「{weapon}」直接被砸扁。'],
			['{weapon} just could not stand up to the weight of {foe}.', '「{weapon}」实在顶不住「{foe}」的分量。'],
			['A thunderous strike from {foe} ended it for {weapon}.', '「{foe}」重锤落下，「{weapon}」到此为止。'],
			['{foeFighter} put real weight behind {foe}. {weapon} felt all of it.', '{foeFighter}把力气全压在「{foe}」上，「{weapon}」全数接收。'],
		],
	},
	stagger: {
		win: [
			['{foe} staggered, {weapon} did not miss. Easy.', '「{foe}」一个趔趄，「{weapon}」没放过机会。'],
			['{weapon} caught {foe} off balance and finished the job.', '「{weapon}」趁「{foe}」站不稳，补上了最后一下。'],
			['A stumble from {foe}, and {weapon} made it count.', '「{foe}」脚下一晃，「{weapon}」抓住不放。'],
			['{weapon} knocked {foe} off its feet, then knocked it out.', '「{weapon}」先打得「{foe}」站不稳，再把它送走。'],
			['{fighter} read the wobble and sent {weapon} in. Over.', '{fighter}看出对手那一晃，催着「{weapon}」上去，结束。'],
		],
		loss: [
			['{weapon} wobbled, {foe} did not miss.', '「{weapon}」晃了一下，「{foe}」没放过。'],
			['{foe} caught {weapon} off balance and made it hurt.', '「{foe}」趁「{weapon}」站不稳，狠狠补刀。'],
			['One stagger too many, and {foe} took the bout from {weapon}.', '多晃了这一下，「{foe}」就把「{weapon}」拿下了。'],
			['{weapon} lost its footing, and {foe} did the rest.', '「{weapon}」脚下失了稳，剩下的交给「{foe}」。'],
			['{foeFighter} saw {weapon} wobble and pounced with {foe}.', '{foeFighter}看到「{weapon}」晃了，立刻让「{foe}」扑上去。'],
		],
	},
	frozen: {
		win: [
			['{weapon} froze {foe} solid and finished it off.', '「{weapon}」把「{foe}」冻得结结实实，顺手收掉。'],
			['{foe} was an ice block by the end. {weapon} did that.', '「{foe}」最后成了一块冰，「{weapon}」干的。'],
			['A frozen {foe} makes an easy target. Ask {weapon}.', '冻住的「{foe}」就是个靶子，问「{weapon}」就知道。'],
			['{weapon} chilled the bout, then ended it.', '「{weapon}」先把场面冻住，再来个了断。'],
			['{fighter} put {foe} on ice with {weapon}. Brr.', '{fighter}用「{weapon}」把对手冻在原地。嘶，好冷。'],
		],
		loss: [
			['{foe} froze {weapon} solid and finished it off.', '「{foe}」把「{weapon}」冻得动弹不得，补上最后一刀。'],
			['{weapon} turned to ice, and {foe} took its time.', '「{weapon}」被冻成冰块，「{foe}」不慌不忙。'],
			['{weapon} was frozen in place. {foe} says thanks.', '「{weapon}」被冻在原地，「{foe}」说声谢谢。'],
			['It got very cold for {weapon} against {foe}.', '碰上「{foe}」，「{weapon}」只觉得一阵彻骨的凉。'],
			['{foeFighter} iced {weapon} with {foe} and walked away.', '{foeFighter}用「{foe}」冻住「{weapon}」，转身走人。'],
		],
	},
	burn: {
		win: [
			['{weapon} set {foe} alight, and the fire did the rest.', '「{weapon}」点着了「{foe}」，剩下的交给火。'],
			['{foe} burned out before {weapon} even had to swing again.', '「{foe}」没等「{weapon}」再出手就烧没了。'],
			['A slow burn from {weapon} won it in the end.', '「{weapon}」那团慢火，最后烧出了胜局。'],
			['{weapon} left {foe} smouldering. Done and dusted.', '「{weapon}」把「{foe}」烤得冒烟，结案。'],
			['{fighter} lit the fuse with {weapon}. {foe} went up.', '{fighter}用「{weapon}」点了火，「{foe}」就这么烧没了。'],
		],
		loss: [
			['{foe} set {weapon} on fire and let it burn.', '「{foe}」点着了「{weapon}」，然后让它自己烧。'],
			['{weapon} burned out in the end. {foe} barely had to try.', '「{weapon}」最后是被烧垮的，「{foe}」几乎没费力。'],
			['A slow burn from {foe} did for {weapon}.', '「{foe}」那团慢火，把「{weapon}」耗没了。'],
			['{weapon} left the ring smouldering.', '「{weapon}」冒着烟败下阵来。'],
			['{foeFighter} lit {foe} up. {weapon} went with it.', '{foeFighter}让「{foe}」烧起来，「{weapon}」也跟着烧没了。'],
		],
	},
	poison: {
		win: [
			['{weapon} left a little poison behind and {foe} paid for it.', '「{weapon}」留下一点毒，「{foe}」自己买了单。'],
			['The venom from {weapon} finished what the blade started.', '「{weapon}」的毒接着把没打完的活儿干完了。'],
			['{foe} was already done for. The poison from {weapon} just took its time.', '「{foe}」早就没救了，「{weapon}」的毒只是慢了一拍。'],
			['{weapon} won by patience, and a bit of venom.', '「{weapon}」靠的是耐心，外加一点毒。'],
			['{fighter} did not have to finish it. {weapon} had already poisoned {foe}.', '{fighter}不用补刀，「{weapon}」已经毒倒了「{foe}」。'],
		],
		loss: [
			['The venom from {foe} got {weapon} in the end.', '「{weapon}」最后栽在「{foe}」的毒上。'],
			['{foe} poisoned {weapon} and simply waited.', '「{foe}」给「{weapon}」下了毒，然后静静等着。'],
			['{weapon} was done for the moment the poison set in.', '毒一入体，「{weapon}」就已经完了。'],
			['A little poison from {foe}, a lot of trouble for {weapon}.', '「{foe}」一点毒，「{weapon}」一大堆麻烦。'],
			['{foeFighter} let the venom on {foe} do the work.', '{foeFighter}让「{foe}」上的毒自己干活。'],
		],
	},
	lightning: {
		win: [
			['{weapon} called down lightning and that was the end of {foe}.', '「{weapon}」引来一道雷，「{foe}」就此终结。'],
			['A bolt from {weapon} arced in for the final blow.', '「{weapon}」的电弧跳出来补上最后一击。'],
			['{foe} never saw the lightning from {weapon} coming.', '「{foe}」根本没看见「{weapon}」的雷。'],
			['{weapon} struck twice, and the second was lightning.', '「{weapon}」出了两下，第二下是雷。'],
			['{fighter} had {weapon} hum with thunder. {foe} went dark.', '{fighter}让「{weapon}」嗡嗡带电，「{foe}」眼前一黑。'],
		],
		loss: [
			['Lightning from {foe} ended {weapon} for good.', '「{foe}」的一道雷，把「{weapon}」彻底送走。'],
			['{weapon} never saw the bolt from {foe} coming.', '「{weapon}」没料到「{foe}」那道电。'],
			['{foe} struck twice, and the second was lightning.', '「{foe}」出了两下，第二下是雷。'],
			['A flash from {foe}, and {weapon} was out.', '「{foe}」一道闪光，「{weapon}」出局。'],
			['{foeFighter} had {foe} call the thunder. {weapon} took it.', '{foeFighter}让「{foe}」唤来雷电，「{weapon}」硬接了。'],
		],
	},
	thorns: {
		win: [
			['{foe} struck {weapon} and got its own thorns back.', '「{foe}」打在「{weapon}」身上，自己扎了一手刺。'],
			['The thorns did it. {weapon} barely lifted a finger.', '全靠那一身刺，「{weapon}」几乎没动手。'],
			['{foe} hit too hard and the thorns on {weapon} noticed.', '「{foe}」下手太重，「{weapon}」的荆棘记下了这笔账。'],
			['{weapon} won by being a very prickly opponent.', '「{weapon}」赢在够扎手。'],
			['{fighter} let {foe} hit. The thorns on {weapon} did the rest.', '{fighter}让「{foe}」尽管打，「{weapon}」的刺自会收拾。'],
		],
		loss: [
			['{weapon} struck {foe} and the thorns bit back.', '「{weapon}」一刀劈在「{foe}」身上，荆棘咬了回来。'],
			['The thorns on {foe} did it. {weapon} did it to itself.', '「{foe}」那身刺赢了，说到底是「{weapon}」自己打的。'],
			['{weapon} hit {foe} once too often. Thorns.', '「{weapon}」多打了「{foe}」一下，刺反噬回来。'],
			['{foe} is a prickly one. {weapon} found out the hard way.', '「{foe}」是个带刺的主，「{weapon}」吃了亏才知道。'],
			['{foeFighter} just stood there with {foe}. The thorns finished {weapon}.', '{foeFighter}带着「{foe}」站着不动，荆棘把「{weapon}」收拾了。'],
		],
	},
	counter: {
		win: [
			['{weapon} turned the parry into a counter. Neat.', '「{weapon}」格开再反手一击，漂亮。'],
			['{foe} swung, {weapon} answered. That was the bout.', '「{foe}」一出手，「{weapon}」立刻回敬，就此收场。'],
			['A sharp riposte from {weapon} settled it.', '「{weapon}」一记反击，定了胜负。'],
			['{weapon} waited for {foe} to commit, then punished it.', '「{weapon}」等「{foe}」出了手，才狠狠还回去。'],
			['{fighter} read {foe} like a book. {weapon} did the counter.', '{fighter}把「{foe}」看得透透的，「{weapon}」反手就是一击。'],
		],
		loss: [
			['{foe} turned the parry into a counter. {weapon} paid.', '「{foe}」格开再反手，「{weapon}」挨了一记。'],
			['{weapon} swung, {foe} answered, and that was the bout.', '「{weapon}」出手，「{foe}」回敬，就此结束。'],
			['A sharp riposte from {foe} ended it.', '「{foe}」一记反击，了结了这局。'],
			['{weapon} overreached, and {foe} punished it.', '「{weapon}」伸得太长，被「{foe}」抓住惩罚。'],
			['{foeFighter} waited for {weapon} to commit. Counter.', '{foeFighter}等着「{weapon}」出手，一个反击。'],
		],
	},
	broke: {
		win: [
			['{foe} cracked under {weapon}. Nobody was surprised.', '「{foe}」在「{weapon}」面前裂开了，不意外。'],
			['{weapon} cracked {foe} and finished the job.', '「{weapon}」先打裂了「{foe}」，然后收尾。'],
			['By the end, {foe} was more crack than weapon.', '到最后，「{foe}」裂缝比刀身还多。'],
			['{weapon} outlasted {foe}, and {foe} did not last.', '「{weapon}」比「{foe}」多撑了一会儿，「{foe}」没撑住。'],
			['{fighter} kept swinging {weapon} until {foe} gave up the ghost.', '{fighter}挥着「{weapon}」不停手，直到「{foe}」断了气。'],
		],
		loss: [
			['{weapon} cracked, and {foe} did not stop.', '「{weapon}」裂了，「{foe}」没有停手。'],
			['A cracked {weapon} was never going to beat {foe}.', '裂开的「{weapon}」赢不了「{foe}」。'],
			['{weapon} gave way first. Smithy to the rescue, maybe.', '「{weapon}」先垮了。也许该找铁匠修修。'],
			['{foe} wore {weapon} down until it cracked.', '「{foe}」把「{weapon}」磨到裂开。'],
			['{foeFighter} kept {foe} swinging. {weapon} could not hold.', '{foeFighter}让「{foe}」一直挥，「{weapon}」撑不住了。'],
		],
	},
	timeout: {
		win: [
			['Time ran out and {weapon} led on points. {s} s of hard grinding.', '时间到，「{weapon}」按血量判胜。熬了 {s} 秒。'],
			['{weapon} and {foe} fought to the bell. {weapon} was ahead by {hp} hp.', '「{weapon}」和「{foe}」打到时间耗尽，「{weapon}」血量领先。'],
			['Nobody went down, but {weapon} was the healthier one.', '谁也没倒下，不过「{weapon}」的血更多。'],
			['{weapon} took the points decision against {foe}.', '「{weapon}」判分赢下「{foe}」。'],
			['{fighter} and {weapon} outlasted {foe} on the clock.', '{fighter}和「{weapon}」在时间上耗赢了「{foe}」。'],
		],
		loss: [
			['Time ran out and {foe} led on points. {weapon} was just short.', '时间到，「{foe}」按血量判胜，「{weapon}」只差一点。'],
			['{weapon} and {foe} fought to the bell. {foe} had {hp} hp left.', '打到时间耗尽，「{foe}」还剩 {hp} 点血，「{weapon}」输在判分。'],
			['Nobody went down, but {foe} was the healthier one.', '谁也没倒下，只是「{foe}」的血更多。'],
			['{foe} took the points decision over {weapon}.', '「{foe}」判分赢下「{weapon}」。'],
			['{foeFighter} and {foe} won it on the clock.', '{foeFighter}和「{foe}」靠时间耗赢了这局。'],
		],
	},
	flawless: {
		win: [
			['{weapon} did not take a scratch. {foe} never had a chance.', '「{weapon}」毫发无伤，「{foe}」根本没机会。'],
			['A flawless win for {weapon}: {hp} hp left and not a dent.', '「{weapon}」赢得干干净净，还剩 {hp} 点血，一道痕都没有。'],
			['{weapon} made it look easy, in {s} s.', '「{weapon}」赢得轻松，只用了 {s} 秒。'],
			['{foe} could not lay a finger on {weapon}.', '「{foe}」连「{weapon}」的边都没碰到。'],
			['{fighter} did not even break a sweat. {weapon} did it all.', '{fighter}连汗都没出，「{weapon}」全包了。'],
		],
		loss: [
			['{foe} did not take a scratch. {weapon} never had a chance.', '「{foe}」毫发无伤，「{weapon}」根本没机会。'],
			['A flawless win for {foe}: {hp} hp left and not a dent.', '「{foe}」赢得干干净净，还剩 {hp} 点血。'],
			['{foe} made it look easy against {weapon}.', '「{foe}」对「{weapon}」赢得毫不费力。'],
			['{weapon} could not lay a finger on {foe}.', '「{weapon}」连「{foe}」的边都没碰到。'],
			['{foeFighter} did not even break a sweat. {weapon} had a rough day.', '{foeFighter}连汗都没出，「{weapon}」今天不好过。'],
		],
	},
	close: {
		win: [
			['{weapon} won with {hp} hp to spare. That was close.', '「{weapon}」赢了，只剩 {hp} 点血，险啊。'],
			['A nail-biter: {weapon} held on by a thread against {foe}.', '好险，「{weapon}」险险挺过「{foe}」。'],
			['{weapon} was nearly down, but not quite. {s} s of nerves.', '「{weapon}」差点就倒了，还好没有。{s} 秒的心惊肉跳。'],
			['{weapon} squeaked it. Check the smithy for bandages.', '「{weapon}」险胜，铁匠铺该备点绷带了。'],
			['{fighter} and {weapon} scraped through with {hp} hp.', '{fighter}和「{weapon}」只剩 {hp} 点血，惊险过关。'],
		],
		loss: [
			['{weapon} was one blow from winning. {foe} had {hp} hp left.', '「{weapon}」差一击就赢了，「{foe}」只剩 {hp} 点血。'],
			['So close. {weapon} nearly had {foe}.', '就差一点，「{weapon}」差点拿下「{foe}」。'],
			['{foe} held on by a thread against {weapon}.', '「{foe}」险险挺过了「{weapon}」。'],
			['{weapon} lost by a whisker. Have another go.', '「{weapon}」只差一线，再来一局吧。'],
			['{foeFighter} and {foe} scraped through with {hp} hp.', '{foeFighter}和「{foe}」只剩 {hp} 点血，侥幸过关。'],
		],
	},
	quick: {
		win: [
			['{weapon} wrapped it up in {s} s. Blink and you missed it.', '「{weapon}」{s} 秒收工，眨眼就过了。'],
			['{foe} lasted {s} s against {weapon}. Not long.', '「{foe}」在「{weapon}」手下撑了 {s} 秒，没多久。'],
			['A lightning-quick win for {weapon}, {s} s flat.', '「{weapon}」赢得飞快，才 {s} 秒。'],
			['{weapon} was in and out in {s} s.', '「{weapon}」{s} 秒速战速决。'],
			['{fighter} had {weapon} finish it in {s} s. Tea is still hot.', '{fighter}让「{weapon}」{s} 秒收场，茶还是热的。'],
		],
		loss: [
			['{foe} wrapped it up in {s} s. {weapon} blinked.', '「{foe}」{s} 秒收工，「{weapon}」刚眨了下眼。'],
			['{weapon} lasted {s} s against {foe}. Not long.', '「{weapon}」在「{foe}」面前只撑了 {s} 秒。'],
			['A very quick loss for {weapon}, {s} s flat.', '「{weapon}」输得飞快，才 {s} 秒。'],
			['{weapon} was in and out in {s} s. Not how it planned it.', '「{weapon}」{s} 秒就出局，计划不是这样的。'],
			['{foeFighter} had {foe} finish it in {s} s.', '{foeFighter}让「{foe}」{s} 秒收场。'],
		],
	},
	long: {
		win: [
			['{weapon} outlasted {foe} over {s} long seconds.', '「{weapon}」熬了漫长的 {s} 秒，熬垮了「{foe}」。'],
			['A long grind, {s} s, and {weapon} still had {hp} hp.', '这仗打得久，{s} 秒，「{weapon}」还剩 {hp} 点血。'],
			['{weapon} and {foe} traded blows for {s} s. {weapon} blinked last.', '「{weapon}」和「{foe}」互砍了 {s} 秒，「{weapon}」后眨眼。'],
			['{weapon} won the long game.', '「{weapon}」赢了这场持久战。'],
			['{fighter} had patience, {weapon} had stamina. {s} s later, it paid off.', '{fighter}有耐心，「{weapon}」有耐力，{s} 秒后见了分晓。'],
		],
		loss: [
			['{foe} outlasted {weapon} over {s} long seconds.', '「{foe}」熬了漫长的 {s} 秒，熬垮了「{weapon}」。'],
			['A long grind, {s} s, and {foe} still had {hp} hp.', '这仗打得久，{s} 秒，「{foe}」还剩 {hp} 点血。'],
			['{weapon} stood tall for {s} s. {foe} stood taller.', '「{weapon}」撑了 {s} 秒，可「{foe}」更能撑。'],
			['{foe} won the long game against {weapon}.', '「{foe}」赢下了和「{weapon}」的持久战。'],
			['{foeFighter} had patience, {foe} had stamina. {s} s later, it showed.', '{foeFighter}有耐心，「{foe}」有耐力，{s} 秒后分出了高下。'],
		],
	},
	hit: {
		win: [
			['{weapon} wins in {s} s with {hp} hp left.', '「{weapon}」{s} 秒拿下，还剩 {hp} 点血。'],
			['{weapon} got the better of {foe}. {s} s, plain and simple.', '「{weapon}」压过了「{foe}」，{s} 秒，干脆。'],
			['{weapon} took {foe} down, blow by blow.', '「{weapon}」一下一下，把「{foe}」磨倒了。'],
			['A solid win for {weapon}. Nothing fancy.', '「{weapon}」赢得扎实，没什么花样。'],
			['{fighter} and {weapon} got it done in {s} s.', '{fighter}和「{weapon}」{s} 秒干完了活。'],
		],
		loss: [
			['{foe} wins in {s} s with {hp} hp left.', '「{foe}」{s} 秒拿下，还剩 {hp} 点血。'],
			['{foe} got the better of {weapon}. {s} s, plain and simple.', '「{foe}」压过了「{weapon}」，{s} 秒，干脆。'],
			['{foe} wore {weapon} down, blow by blow.', '「{foe}」一下一下，把「{weapon}」磨倒了。'],
			['A solid win for {foe}. {weapon} needs another go.', '「{foe}」赢得扎实，「{weapon}」得再练练。'],
			['{foeFighter} and {foe} got it done in {s} s.', '{foeFighter}和「{foe}」{s} 秒干完了活。'],
		],
	},
};

// Short second clauses, appended when the main sentence is a kill cause.
export const SUMMARY_TAIL = {
	flawless: {
		win: [['Not a scratch on it.', '连道痕都没留。'], ['Flawless.', '完美无瑕。'], ['{foe} never got near.', '「{foe}」连边都没沾到。']],
		loss: [['Not a scratch on {foe}.', '「{foe}」毫发无伤。'], ['Flawless, sadly.', '对方完美，可惜。'], ['{weapon} never got near.', '「{weapon}」连边都没沾到。']],
	},
	close: {
		win: [['Just {hp} hp left.', '只剩 {hp} 点血。'], ['That was close.', '险得很。'], ['By a thread.', '就差一线。']],
		loss: [['{foe} had just {hp} hp left.', '「{foe}」只剩 {hp} 点血。'], ['It was that close.', '就差这么一点。'], ['By a thread.', '就差一线。']],
	},
	quick: {
		win: [['Over in {s} s.', '{s} 秒结束。'], ['All done in {s} s.', '{s} 秒搞定。'], ['{s} s, no more.', '只用了 {s} 秒。']],
		loss: [['Over in {s} s.', '{s} 秒就结束了。'], ['Done in {s} s.', '{s} 秒收场。'], ['Only {s} s.', '才 {s} 秒。']],
	},
	long: {
		win: [['A {s} s slog.', '足足打了 {s} 秒。'], ['{s} s of grinding.', '磨了 {s} 秒。'], ['It took {s} s.', '花了 {s} 秒。']],
		loss: [['A {s} s slog.', '足足打了 {s} 秒。'], ['{s} s of grinding.', '磨了 {s} 秒。'], ['It took {s} s.', '花了 {s} 秒。']],
	},
};

const VARS = /\{(\w+)\}/g;
function usable(tpl, vals) {
	for (const m of tpl.matchAll(VARS)) if (vals[m[1]] === '' || vals[m[1]] == null) return false;
	return true;
}
function fill(tpl, vals) { return tpl.replace(VARS, (_, k) => vals[k] ?? ''); }

function pickFrom(pool, li, vals, rng, salt) {
	const ok = pool.filter((p) => usable(p[li], vals));
	const list = ok.length ? ok : pool.filter((p) => usable(p[li], { ...vals, fighter: '', foeFighter: '' }));
	const use = list.length ? list : pool;
	const t = use[Math.floor(rand01(rng, salt) * use.length) % use.length][li];
	return fill(t, vals).replace(/\s{2,}/g, ' ').trim();
}

export function fightSummary({ lang = 'en', won = true, weapon = '', foeWeapon = '', fighter = '', foeFighter = '', time, hp, maxHp, finish, events, rng = 1 } = {}) {
	const li = lang === 'zh' ? 1 : 0;
	const side = won ? 'win' : 'loss';
	const fin = typeof finish === 'string' ? { main: finish, flags: [finish] } : (finish || { main: 'hit', flags: [] });
	const main = SUMMARY[fin.main] ? fin.main : 'hit';
	const vals = {
		weapon, foe: foeWeapon, fighter, foeFighter,
		s: Number.isFinite(time) ? String(Math.round(time)) : '',
		hp: Number.isFinite(hp) ? String(Math.max(0, Math.round(hp))) : '',
	};
	const headline = pickFrom(SUMMARY[main][side], li, vals, rng, 1);
	// Secondary clause only after a kill-cause sentence; state flags first.
	let line = '';
	if (KILL_ORDER.includes(main) || main === 'timeout') {
		const flags = fin.flags || [];
		const ratio = Number.isFinite(hp) && Number.isFinite(maxHp) && maxHp > 0 ? hp / maxHp : null;
		const t = Number.isFinite(time) ? time : null;
		let tail = null;
		if (flags.includes('flawless') || (ratio !== null && ratio >= FLAWLESS)) tail = 'flawless';
		else if (flags.includes('close') || (ratio !== null && ratio < CLOSE)) tail = 'close';
		else if (flags.includes('quick') || (t !== null && t < QUICK)) tail = 'quick';
		else if (flags.includes('long') || (t !== null && t > LONG)) tail = 'long';
		if (main === 'timeout') tail = null;
		if (tail) {
			const cand = SUMMARY_TAIL[tail][side].filter((p) => usable(p[li], vals));
			if (cand.length) line = pickFrom(cand, li, vals, rng, 2);
			// Do not repeat info the headline already carries.
			if (line && headline.includes(line.replace(/\.$/, ''))) line = '';
		}
	}
	return { headline, line };
}
