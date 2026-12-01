import { theme } from './design.jsx';
import { workbenchUrl } from './intake.js';
import { workbenchLinkCopy } from './locale.jsx';

let activeLink;

export function removeWorkbenchLink() {
  activeLink?.element?.remove();
  activeLink = undefined;
}

export async function addWorkbenchLink(kintone, mobile) {
  const header = mobile ? kintone.mobile?.app?.getHeaderSpaceElement?.() : kintone.app?.getHeaderMenuSpaceElement?.();
  if (header && activeLink?.header === header) return;
  removeWorkbenchLink();
  if (!header) return;

  const pending = { header };
  activeLink = pending;
  const url = await workbenchUrl(kintone, mobile);
  if (activeLink !== pending) return;
  if (!url || !header.isConnected) {
    removeWorkbenchLink();
    return;
  }

  const { lang, label } = workbenchLinkCopy();
  const link = document.createElement('a');
  link.href = url;
  link.lang = lang;
  link.textContent = label;
  Object.assign(link.style, {
    display: 'inline-flex',
    alignItems: 'center',
    boxSizing: 'border-box',
    minHeight: mobile ? '40px' : '34px',
    margin: mobile ? '8px 12px' : '0 0 0 8px',
    padding: '0 12px',
    border: `1px solid ${theme.palette.divider}`,
    borderRadius: '6px',
    backgroundColor: theme.palette.background.paper,
    color: theme.palette.primary.dark,
    fontFamily: theme.typography.fontFamily,
    fontSize: '14px',
    fontWeight: '600',
    textDecoration: 'none',
  });
  header.append(link);
  pending.element = link;
}
