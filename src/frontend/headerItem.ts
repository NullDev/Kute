export function dressHeaderItem(right: Element, item: HTMLElement, separator: HTMLElement, icon: string, label: string): void{
    const scope = [...(right.querySelector('.nav-item[class*="svelte-"]')?.classList ?? [])].find((name) => name.startsWith("svelte-")) ?? "";
    item.style.cssText = "";
    item.className = `nav-item ${scope}`;
    item.innerHTML = `<span class="material-icons nav-mat-icon ${scope}">${icon}</span> <span class="nav-label ${scope}">${label}</span>`;
    separator.className = "verticalSeparator";
    separator.style.cssText = "height: 35px;";
}
