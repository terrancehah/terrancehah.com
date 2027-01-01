// Smooth wheel and trackpad scrolling, for a mouse only. On a phone Lenis's touch
// listeners make every swipe wait for the page's own work, then jump to catch up.
if (window.Lenis && matchMedia('(pointer: fine)').matches) new Lenis({ autoRaf: true, anchors: true });
