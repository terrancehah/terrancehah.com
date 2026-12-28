// The address the API's rate limits count by. One home connection owns a whole
// IPv6 /64, so counting full addresses lets a client change address to get a
// fresh allowance. In its own file because a Worker's entry module should only
// export handlers.
export function limitIp(ip) {
	if (!ip.includes(':')) return ip;

	// A trailing dotted IPv4 (::ffff:1.2.3.4) stands for the last two groups.
	const hex = ip.toLowerCase().replace(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/, (all, a, b, c, d) =>
		`${((+a << 8) | +b).toString(16)}:${((+c << 8) | +d).toString(16)}`);

	// '::' stands for however many zero groups make eight.
	const [head, tail] = hex.split('::').map((part) => (part ? part.split(':') : []));
	const zeros = tail ? Array(Math.max(0, 8 - head.length - tail.length)).fill('0') : [];
	const groups = [...head, ...zeros, ...(tail || [])].map((group) => parseInt(group, 16));

	// IPv4-mapped is one IPv4 client; its /64 would be shared by all of IPv4.
	if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) {
		return [groups[6] >> 8, groups[6] & 255, groups[7] >> 8, groups[7] & 255].join('.');
	}
	return `${groups.slice(0, 4).map((group) => group.toString(16)).join(':')}::`;
}
