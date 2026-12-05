// Screen kit: tiny DOM helpers. The kit keeps its own copy so it can move into the shared engine without the game.
//   el(tag, props, ...children)  props: class, text, on:{event:fn}, attrs:{}, data:{}, style:{}
//   svg(tag, attrs, ...children)
//   clear(node)
const SVG_NS = 'http://www.w3.org/2000/svg';
function add(node, kids) {
  for (const c of kids) {
    if (c == null || c === false) continue;
    if (Array.isArray(c)) add(node, c);
    else node.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}
export function el(tag, props, ...kids) {
  const n = document.createElement(tag);
  if (props) for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k === 'on') for (const [e, f] of Object.entries(v)) n.addEventListener(e, f);
    else if (k === 'attrs') for (const [a, av] of Object.entries(v)) { if (av != null && av !== false) n.setAttribute(a, av === true ? '' : av); }
    else if (k === 'data') for (const [d, dv] of Object.entries(v)) { if (dv != null) n.dataset[d] = dv; }
    else if (k === 'style') Object.assign(n.style, v);
    else n.setAttribute(k, v === true ? '' : v);
  }
  return add(n, kids);
}
export function svg(tag, attrs, ...kids) {
  const n = document.createElementNS(SVG_NS, tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) if (v != null && v !== false) n.setAttribute(k, v);
  return add(n, kids);
}
export function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); return node; }
