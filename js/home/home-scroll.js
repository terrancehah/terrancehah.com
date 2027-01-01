// Smooth wheel and trackpad scrolling, for a mouse only. On a phone Lenis's touch
// listeners make every swipe wait for the page's own work, then jump to catch up.
// A quick lerp: at the default 0.1 the page glides on for most of a second after the wheel stops.
if (window.Lenis && matchMedia('(pointer: fine)').matches) new Lenis({ autoRaf: true, anchors: true, lerp: 0.2 });
