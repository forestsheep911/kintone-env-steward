import assert from 'node:assert/strict';
import test from 'node:test';
import { checkDeliveryLinks } from '../tools/check-delivery-links.mjs';

function delivery() {
  return {
    schema_version: '1.0',
    space_url: 'https://dev.example.test/k/#/space/15',
    observed_page: '/k/#/space/15/thread/29',
    apps: [{
      app_id: '18', space_id: '15', published_revision: '8', purpose: '现场巡查登记',
      views: [{ name: '待跟进', id: '31' }, { name: '全部', id: '32' }],
      reports: [{ name: '按展区统计', id: '33' }],
    }],
    expected_links: [
      { label: '手机录入', app_id: '18', kind: 'mobile' },
      { label: '电脑待跟进', app_id: '18', kind: 'list', setting_name: '待跟进' },
      { label: '按展区统计', app_id: '18', kind: 'report', setting_name: '按展区统计' },
    ],
    observed_links: [
      { label: '手机录入', href: '/k/m/18/' },
      { label: '电脑待跟进', href: 'https://dev.example.test/k/18/?view=31' },
      { label: '按展区统计', href: '/k/18/report?report=33' },
      { label: '使用说明', href: '/k/#/space/15/thread/29' },
    ],
  };
}

test('delivery links match the observed Space and published names for each documented App', () => {
  const input = delivery();
  input.apps.push({ app_id: '19', space_id: '15', published_revision: '4', purpose: '展区目录', views: [], reports: [] });
  input.expected_links.push({ label: '展区目录', app_id: '19', kind: 'app' });
  input.observed_links.push({ label: '展区目录', href: '/k/19' });
  const result = checkDeliveryLinks(input);
  assert.equal(result.result, 'passed');
  assert.deepEqual(result.apps, [{ app_id: '18', published_revision: '8' }, { app_id: '19', published_revision: '4' }]);
  assert.deepEqual(result.links.map(({ status }) => status), Array(4).fill('matched'));
});

test('delivery links reject copied targets, valid but wrong views, and missing or ambiguous links', () => {
  const input = delivery();
  input.observed_links[0].href = '/k/m/17/';
  input.observed_links[1].href = '/k/18/?view=32';
  input.observed_links[2].href = 'https://other.example.test/k/18/report?report=33';
  assert.deepEqual(checkDeliveryLinks(input).links.map(({ status }) => status), Array(3).fill('different_target'));

  input.observed_links.splice(1, 1);
  input.observed_links.push(input.observed_links[1]);
  const result = checkDeliveryLinks(input);
  assert.equal(result.result, 'failed');
  assert.deepEqual(result.links.map(({ status }) => status), ['different_target', 'missing', 'duplicate']);
  input.observed_page = '/k/#/space/14/thread/15';
  assert.throws(() => checkDeliveryLinks(input), /formal delivery Space/);
  input.observed_page = '/k/#/space/15';
  input.apps[0].space_id = '14';
  assert.throws(() => checkDeliveryLinks(input), /belong to the delivery Space/);
});
