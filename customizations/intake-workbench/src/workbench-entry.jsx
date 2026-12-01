import React from 'react';
import { createPortal } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { appId } from './intake.js';
import { LocaleProvider } from './locale.jsx';
import { Workbench } from './workbench.jsx';

const mountId = 'steward-intake-workbench';
const indexEvents = ['app.record.index.show', 'mobile.app.record.index.show'];
const rendered = new WeakSet();
const kintone = window.kintone;
let mobileWorkbench;

function closeMobileWorkbench() {
  if (!mobileWorkbench) return;
  const { mount, root, observer } = mobileWorkbench;
  mobileWorkbench = undefined;
  observer.disconnect();
  root.unmount();
  rendered.delete(mount);
}

kintone?.events.on(indexEvents, (event) => {
  const mobile = event.type === indexEvents[1];
  const isWorkbench = Number(event.appId) === appId && (!event.viewType || event.viewType === 'custom');
  const mount = isWorkbench ? document.getElementById(mountId) : null;
  if (mobile && mobileWorkbench?.mount !== mount) closeMobileWorkbench();
  if (!mount || rendered.has(mount)) return event;

  rendered.add(mount);
  const root = createRoot(mount);
  const workbench = <LocaleProvider><Workbench kintone={kintone} mobile={mobile} /></LocaleProvider>;
  if (mobile) {
    const observer = new MutationObserver(() => {
      if (!mount.isConnected && mobileWorkbench?.mount === mount) closeMobileWorkbench();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    mobileWorkbench = { mount, root, observer };
    root.render(createPortal(workbench, document.body));
  } else {
    root.render(workbench);
  }
  return event;
});

kintone?.events.on(['mobile.app.record.detail.show', 'mobile.app.record.create.show', 'mobile.app.record.edit.show'], (event) => {
  if (Number(event.appId) === appId) closeMobileWorkbench();
  return event;
});
