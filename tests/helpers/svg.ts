/** Each exported item starts a top-level group. Keep nested groups with their item. */
export function svgItems(svg: string) {
  const items = new Map<string, string>();
  const body = svg.slice(0, svg.lastIndexOf('</svg>'));
  for (const group of body.split(/(?=<g data-ad-id=")/).slice(1)) {
    const id = group.split('"', 2)[1];
    items.set(id, group);
  }
  return items;
}
