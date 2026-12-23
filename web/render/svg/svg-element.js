// MPL-2.0. Ported from @turbowarp/scratch-svg-renderer/src/svg-element.js.
export class SvgElement {
    static get svg () { return 'http://www.w3.org/2000/svg'; }
    static get xmlns () { return 'http://www.w3.org/2000/xmlns'; }
    static get xlink () { return 'http://www.w3.org/1999/xlink'; }
    static attributeNamespace () {
        return {
            href: SvgElement.xlink,
            xlink: SvgElement.xmlns,
            xmlns: `${SvgElement.xmlns}/`,
            'xmlns:xlink': `${SvgElement.xmlns}/`
        };
    }
    static create (tag, attributes, formatter) {
        return SvgElement.set(document.createElementNS(SvgElement.svg, tag), attributes, formatter);
    }
    static get (node, name) {
        const namespace = SvgElement.attributeNamespace()[name];
        const value = namespace ? node.getAttributeNS(namespace, name) : node.getAttribute(name);
        return value === 'null' ? null : value;
    }
    static set (node, attributes, formatter) {
        for (const name in attributes) {
            let value = attributes[name];
            const namespace = SvgElement.attributeNamespace()[name];
            if (typeof value === 'number' && formatter) value = formatter.number(value);
            if (namespace) node.setAttributeNS(namespace, name, value);
            else node.setAttribute(name, value);
        }
        return node;
    }
}
