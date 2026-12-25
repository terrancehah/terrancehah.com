/* The language words pacey.js expects, in English mode, for tests that lift
   functions out of it. tr() and siteLang are the real ones from
   js/site-lang.js; coach() returns its text, as it does in English.

   Usage:  vm.createContext({ ...require("./pacey-in-english"), ... })
*/

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const window = {};
const script = { hasAttribute: (name) => name === "data-app", getAttribute: () => null };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "js", "site-lang.js"), "utf8"), {
	window,
	document: { documentElement: { lang: "en" }, currentScript: script, addEventListener() {} },
	localStorage: { getItem: () => null, setItem() {} },
});

module.exports = {
	siteLang: window.siteLang,
	tr: window.tr,
	coach: (text) => text,
	coachReady: () => Promise.resolve(),
};
