import React from 'react';
import { createRoot } from 'react-dom/client';
import { appId } from './intake.js';
import { Workbench } from './workbench.jsx';

const mountId = 'steward-intake-workbench';
const indexEvents = ['app.record.index.show', 'mobile.app.record.index.show'];
const rendered = new WeakSet();
const kintone = window.kintone;

kintone?.events.on(indexEvents, (event) => {
  if (Number(event.appId) !== appId || (event.viewType && event.viewType !== 'custom')) return event;
  const mount = document.getElementById(mountId);
  if (!mount || rendered.has(mount)) return event;

  rendered.add(mount);
  const mobile = event.type === indexEvents[1];
  createRoot(mount).render(<Workbench kintone={kintone} mobile={mobile} />);
  return event;
});
