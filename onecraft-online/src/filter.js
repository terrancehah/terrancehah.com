// A small offensive-word filter for player and weapon names (EN + 中文).
// Names are normalised first: lower case, accents folded, everything that is
// not a letter or digit removed (so "f u c k" and "f.u.c.k" match), and a few
// look-alike digits swapped back. It is deliberately small: it stops the
// obvious, it is not moderation.

// Matched anywhere in the squashed name.
const BLOCK_ANYWHERE = [
	'fuck', 'shit', 'bitch', 'cunt', 'nigger', 'nigga', 'faggot', 'whore', 'slut', 'dickhead', 'bastard', 'asshole', 'cocksucker',
	'motherfucker', 'wanker', 'twat', 'rapist', 'nazi', 'hitler', 'kys', 'killyourself',
	'操你', '肏', '妈的', '他妈的', '傻逼', '傻屄', '煞笔', '沙比', '婊子', '贱人', '去死', '狗娘', '你妈', '操你妈', '干你娘', '幹你娘', '肏你', '鸡巴', '雞巴', '屌', '强奸', '強姦', '习近平', '共产党', '法轮', '纳粹', '納粹',
];
// Short words: only when they are a whole word of the name (so "class" is fine).
const BLOCK_WORDS = new Set(['ass', 'cum', 'dick', 'cock', 'pussy', 'porn', 'sex', 'rape', 'fag', 'tit', 'tits', 'piss', 'damn']);

const LEET = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', '@': 'a', $: 's' };

export function squash(text) {
	const folded = String(text ?? '').normalize('NFKD').toLowerCase().replace(/[̀-ͯ]/g, '');
	const leet = folded.replace(/[01345 7@$]/g, (c) => LEET[c] ?? c);
	return leet.replace(/[^\p{L}\p{N}]/gu, '');
}

export function isBlocked(text) {
	const raw = String(text ?? '');
	for (const candidate of [raw.normalize('NFKD').toLowerCase().replace(/[̀-ͯ]/g, '').replace(/[^\p{L}\p{N}]/gu, ''), squash(raw)]) {
		for (const w of BLOCK_ANYWHERE) if (candidate.includes(w)) return true;
	}
	const words = raw.normalize('NFKD').toLowerCase().replace(/[̀-ͯ]/g, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
	for (const w of words) {
		if (BLOCK_WORDS.has(w)) return true;
		if (BLOCK_WORDS.has(squash(w))) return true;
	}
	return false;
}
