// Smooth wheel and trackpad scrolling. Touch keeps the phone's own momentum, and
// Lenis turns itself off for reduced motion. Without it the page scrolls natively.
if (window.Lenis) new Lenis({ autoRaf: true, anchors: true });
