import React, { useEffect, useMemo, useRef, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import IconButton from '@mui/material/IconButton';
import InputAdornment from '@mui/material/InputAdornment';
import LinearProgress from '@mui/material/LinearProgress';
import ListItemButton from '@mui/material/ListItemButton';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { ThemeProvider } from '@mui/material/styles';
import { DateLabel, Detail, Status } from './detail.jsx';
import { Icon, theme } from './design.jsx';
import { Feedback } from './feedback.jsx';
import { languages, useLocale } from './locale.jsx';
import { appId, byRecentUpdate, displayedStatus, feedbackReady, loadRequests, mayAddRecords, nativeListUrl, parkedStatus, requestFamily, statuses } from './intake.js';

function Header({ canAdd, mobile, refresh, busy, nativeList }) {
  const { language, chooseLanguage, t } = useLocale();
  return (
    <Box component="header" sx={{
      display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1.25,
      px: { xs: 1.5, sm: 3 }, py: { xs: 1.5, sm: 2 }, flexShrink: 0,
      bgcolor: '#132546', backgroundImage: 'linear-gradient(115deg, #132546, #183664)', color: 'white',
      borderBottom: '1px solid #203d66',
    }}>
      <Stack direction="row" spacing={{ xs: 1, sm: 1.5 }} alignItems="center" sx={{ minWidth: 0 }}>
        <Box sx={{
          display: { xs: 'none', sm: 'grid' }, placeItems: 'center',
          width: 42, height: 42, flexShrink: 0, border: '1px solid #5d7eb2', borderRadius: 2,
          bgcolor: '#274a81', color: '#fff',
        }}>
          <Icon name="inbox" sx={{ fontSize: 23 }} />
        </Box>
        <Box sx={{ minWidth: 0 }}>
          <Typography
            component="a" href="/k/#/space/16"
            sx={{ color: '#d5e5fe', display: { xs: 'none', sm: 'inline' }, textDecoration: 'none', fontSize: 12, '&:hover': { textDecoration: 'underline' } }}
          >
            {t('workspace')}
          </Typography>
          <Typography component="h1" sx={{ fontSize: { xs: 17, sm: 22 }, m: 0, fontWeight: 800, lineHeight: 1.25 }}>{t('workbench')}</Typography>
        </Box>
      </Stack>
      <Stack direction="row" spacing={{ xs: 0.25, sm: 1 }} alignItems="center" useFlexGap
        flexWrap="wrap" sx={{ flexShrink: { xs: 1, sm: 0 }, justifyContent: 'flex-end' }}>
        {nativeList && <Button href={nativeList} aria-label={t('nativeList')}
          sx={{ minHeight: 44, minWidth: 0, px: 1, color: '#e6efff', whiteSpace: 'nowrap' }}>
          {t('nativeListShort')}
        </Button>}
        <Box component="select" aria-label={t('language')} value={language}
          onChange={(event) => chooseLanguage(event.target.value)}
          sx={{ minHeight: 44, maxWidth: '100%', color: 'inherit', font: 'inherit', bgcolor: '#193a77',
            border: '1px solid #5d7eb2', borderRadius: 1, px: 0.75 }}>
          {languages.map(({ id, label }) => <option key={id} value={id} lang={id}>{label}</option>)}
        </Box>
        <IconButton
          aria-label={t('refresh')} title={t('refresh')} onClick={refresh} disabled={busy}
          sx={{ minWidth: 44, minHeight: 44, color: '#e6efff', '&.Mui-disabled': { color: '#788fae' } }}
        >
          <Icon name="refresh" />
        </IconButton>
        {canAdd && <Button
          href={`/k/${mobile ? 'm/' : ''}${appId}/edit`} variant="contained" startIcon={<Icon name="plus" />}
          sx={{ bgcolor: '#dce8ff', color: '#193a77', px: { xs: 1.25, sm: 1.75 }, minHeight: 44, '&:hover': { bgcolor: '#e9f0ff' } }}
        >
          {t('newRequest')}
        </Button>}
      </Stack>
    </Box>
  );
}

function OrderList({ items, visible, selectedId, status, onStatus, search, onSearch, onSelect, loading, selectedRow }) {
  const { t, valueLabel } = useLocale();
  return (
    <Stack sx={{ height: '100%', minHeight: 0 }}>
      <Box sx={{ p: { xs: 2, sm: 2.5 }, pb: 1.75, borderBottom: '1px solid', borderColor: 'divider' }}>
        <Stack direction="row" justifyContent="space-between" alignItems="baseline" spacing={1} sx={{ mb: 1.75 }}>
          <Typography component="h2" sx={{ fontSize: 20, fontWeight: 800 }}>{t('requests')}</Typography>
          <Typography variant="caption" color="text.secondary" aria-live="polite">
            {loading && items.length === 0 ? t('loading') : t('requestCount', { shown: visible.length, total: items.length })}
          </Typography>
        </Stack>
        <TextField
          fullWidth size="small" label={t('search')}
          placeholder={t('searchHint')} value={search} onChange={(event) => onSearch(event.target.value)}
          slotProps={{
            input: {
              startAdornment: <InputAdornment position="start"><Icon name="search" sx={{ fontSize: 18 }} /></InputAdornment>,
              endAdornment: search && (
                <InputAdornment position="end">
                  <IconButton size="small" aria-label={t('clearSearch')} onClick={() => onSearch('')}><Icon name="close" sx={{ fontSize: 17 }} /></IconButton>
                </InputAdornment>
              ),
            },
          }}
          sx={{ mb: 1.5, '& .MuiInputBase-root': { minHeight: 44 } }}
        />
        <Stack role="group" aria-label={t('filterStatus')} direction="row" gap={0.6} useFlexGap flexWrap="wrap">
          {['', ...statuses, parkedStatus].map((value) => (
            <Chip
              key={value} label={value ? valueLabel(value) : t('all')} clickable onClick={() => onStatus(value)} aria-pressed={status === value}
              variant={status === value ? 'filled' : 'outlined'} color={status === value ? 'primary' : 'default'}
              sx={{ height: { xs: 40, md: 32 }, '& .MuiChip-label': { px: 1 } }}
            />
          ))}
        </Stack>
      </Box>
      <Box component="ul" sx={{ flex: 1, listStyle: 'none', m: 0, p: 1.25, overflowY: 'auto', overscrollBehavior: 'contain' }}>
        {visible.map((order) => (
          <Box component="li" key={order.id} sx={{ mb: 0.75 }}>
            <ListItemButton
              component="button" type="button" selected={order.id === selectedId}
              ref={order.id === selectedId ? selectedRow : undefined}
              aria-current={order.id === selectedId ? 'true' : undefined}
              onClick={() => onSelect(order.id)}
              sx={{
                width: '100%', fontFamily: 'inherit', p: 1.5, borderRadius: 2, border: '1px solid',
                borderColor: 'transparent', textAlign: 'left', alignItems: 'flex-start',
                '&.Mui-selected': { bgcolor: '#eaf1ff', borderColor: '#c5d6f7', boxShadow: 'inset 3px 0 #2856bd' },
                '&.Mui-selected:hover': { bgcolor: '#e2ecff' },
              }}
            >
              <Box sx={{ flex: 1, minWidth: 0 }}>
                <Stack direction="row" justifyContent="space-between" alignItems="center" spacing={0.75} sx={{ mb: 0.5 }}>
                  <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 700 }}>#{order.id} · {valueLabel(order.kind)}</Typography>
                  <Status value={displayedStatus(order)} />
                </Stack>
                <Typography variant="body2" sx={{ fontWeight: 750, overflowWrap: 'anywhere', lineHeight: 1.45 }}>{order.title || t('untitled')}</Typography>
                <Stack direction="row" spacing={1} justifyContent="space-between" sx={{ mt: 0.5 }}>
                  <Typography variant="caption" color="text.secondary" noWrap>{order.customer}</Typography>
                  <Typography variant="caption" color="text.secondary" sx={{ flexShrink: 0 }}><DateLabel value={order.updatedAt} /></Typography>
                </Stack>
              </Box>
            </ListItemButton>
          </Box>
        ))}
        {!loading && !visible.length && (
          <Box component="li" sx={{ px: 1.5, py: 3.5 }}>
            <Typography variant="body2" color="text.secondary">{t(items.length ? 'noMatches' : 'noRequests')}</Typography>
          </Box>
        )}
      </Box>
    </Stack>
  );
}

export function Workbench({ kintone, mobile }) {
  const { language, t } = useLocale();
  const mount = useRef(null);
  const detailPane = useRef(null);
  const selectedRow = useRef(null);
  const returnFocus = useRef(false);
  const [orders, setOrders] = useState([]);
  const [canAdd, setCanAdd] = useState(false);
  const [nativeList, setNativeList] = useState('');
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState(false);
  const [reload, setReload] = useState(0);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [showDetail, setShowDetail] = useState(false);
  const [feedbackRoot, setFeedbackRoot] = useState(null);
  const [notice, setNotice] = useState(null);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setFailure(false);
    loadRequests(kintone, controller.signal)
      .then((data) => setOrders(data.sort(byRecentUpdate)))
      .catch(() => { if (!controller.signal.aborted) setFailure(true); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    mayAddRecords(kintone, mobile).then((allowed) => {
      if (!controller.signal.aborted) setCanAdd(allowed);
    });
    nativeListUrl(kintone, mobile).then((url) => {
      if (!controller.signal.aborted) setNativeList(url);
    });
    return () => controller.abort();
  }, [kintone, mobile, reload]);

  const filtered = useMemo(() => {
    const query = search.trim().toLocaleLowerCase().replace(/^#/, '');
    return orders.filter((order) => {
      const matchesQuery = !query || [order.id, order.title || t('untitled'), order.customer].some((part) => part.toLocaleLowerCase().includes(query));
      return matchesQuery && (!status || displayedStatus(order) === status);
    });
  }, [orders, search, status, t]);

  const selected = filtered.find(({ id }) => id === selectedId) ?? filtered[0];
  const family = selected ? requestFamily(orders, selected) : [];
  const root = selected?.rootVisible ? family.find(({ id }) => id === selected.rootId) : undefined;

  useEffect(() => {
    if (!showDetail && returnFocus.current) {
      returnFocus.current = false;
      selectedRow.current?.focus({ preventScroll: true });
    }
    if (!detailPane.current) return;
    detailPane.current.scrollTop = 0;
    if (showDetail && selectedId && selected?.id === selectedId && window.matchMedia('(max-width: 899px)').matches) {
      detailPane.current.querySelector('[data-workbench-detail-title]')?.focus({ preventScroll: true });
    }
  }, [showDetail, selectedId, selected?.id]);

  function refresh() {
    setReload((previous) => previous + 1);
  }

  function select(id) {
    if (!filtered.some((order) => order.id === id)) {
      setSearch('');
      setStatus('');
    }
    setSelectedId(id);
    setShowDetail(true);
  }

  function backToList() {
    returnFocus.current = true;
    setShowDetail(false);
  }

  function created(id) {
    setFeedbackRoot(null);
    setNotice({ id });
    if (id) {
      setSearch('');
      setStatus('');
      setSelectedId(id);
      setShowDetail(true);
    }
    refresh();
  }

  return (
    <ThemeProvider theme={theme}>
      <Box
        ref={mount}
        className="steward-intake-shell"
        lang={language}
        sx={{
          position: 'fixed', inset: 0, zIndex: 20000,
          display: 'flex', flexDirection: 'column', isolation: 'isolate', overflow: 'hidden',
          bgcolor: 'background.default', color: 'text.primary', fontFamily: theme.typography.fontFamily,
          textAlign: 'left', lineHeight: 1.5,
        }}
      >
        <Header canAdd={canAdd} mobile={mobile} refresh={refresh} busy={loading} nativeList={nativeList} />
        {loading && <LinearProgress aria-label={t('loadingRequests')} sx={{ flexShrink: 0 }} />}
        {failure && (
          <Alert severity="error" sx={{ flexShrink: 0 }} action={<Button color="inherit" onClick={refresh}>{t('retry')}</Button>}>
            {t('loadFailed')}
          </Alert>
        )}
        {notice && (
          <Alert severity="success" sx={{ flexShrink: 0 }} onClose={() => setNotice(null)}>
            {notice.id ? t('feedbackCreated', { id: notice.id }) : t('feedbackReturned')}
            {notice.id && !loading && !orders.some(({ id }) => id === notice.id) &&
              ` ${t('feedbackNotListed')}`}
          </Alert>
        )}
        <Box sx={{ flex: 1, minHeight: 0, display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: 'minmax(290px, 31%) minmax(0, 1fr)', lg: '380px minmax(0, 1fr)' } }}>
          <Box
            component="aside" aria-label={t('requestNavigation')}
            sx={{ display: { xs: showDetail && selected ? 'none' : 'block', md: 'block' }, minHeight: 0, bgcolor: 'background.paper', borderRight: { md: '1px solid #dce4f0' } }}
          >
            <OrderList
              items={orders} visible={filtered} selectedId={selected?.id} status={status} onStatus={setStatus}
              search={search} onSearch={setSearch} onSelect={select} loading={loading} selectedRow={selectedRow}
            />
          </Box>
          <Box
            ref={detailPane} component="main" aria-label={t('requestDetails')}
            sx={{ display: { xs: showDetail && selected ? 'block' : 'none', md: 'block' }, minWidth: 0, overflowY: 'auto', overscrollBehavior: 'contain', px: { xs: 1.5, sm: 2.75, lg: 3.5 }, py: { xs: 1.5, sm: 2.75 } }}
          >
            {selected ? (
              <Detail request={selected} family={family} root={root} onSelect={select} mobile={mobile} mobileBack={backToList}
                canAdd={canAdd && feedbackReady(root)} onFeedback={() => setFeedbackRoot(root)} />
            ) : !loading && !failure && (
              <Stack alignItems="center" justifyContent="center" spacing={1.25} sx={{ minHeight: '72%', textAlign: 'center' }}>
                <Icon name="inbox" sx={{ color: '#8095b7', fontSize: 36 }} />
                <Typography variant="body2" color="text.secondary">{t('selectRequest')}</Typography>
              </Stack>
            )}
          </Box>
        </Box>
        {feedbackRoot && <Feedback root={feedbackRoot} kintone={kintone} mobile={mobile}
          container={() => mount.current} onClose={() => setFeedbackRoot(null)} onCreated={created}
          onCheck={() => { setFeedbackRoot(null); refresh(); }} />}
      </Box>
    </ThemeProvider>
  );
}
