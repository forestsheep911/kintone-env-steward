import React from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Paper from '@mui/material/Paper';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { Icon } from './design.jsx';
import { useLocale } from './locale.jsx';
import { appId, byRecentUpdate, currentDelivery, displayedStatus, formalDeliveryNotes, latestDelivery, nextStep } from './intake.js';

const statusColors = {
  已挂起: ['#fff1df', '#77480b'],
  待交接: ['#fff4d9', '#76500c'],
  制作中: ['#e8efff', '#1b49a4'],
  待验收: ['#f0eaff', '#5430a5'],
  已交付: ['#e2f4eb', '#216041'],
};

export function Status({ value }) {
  const { t, valueLabel } = useLocale();
  const [backgroundColor, color] = statusColors[value] ?? ['#edf1f7', '#465670'];
  return <Chip label={value ? valueLabel(value) : t('statusUnknown')} size="small" sx={{ backgroundColor, color }} />;
}

export function Kind({ value }) {
  const { valueLabel } = useLocale();
  return <Chip label={valueLabel(value)} size="small" variant="outlined" sx={{ color: '#354866', borderColor: '#cfd9e8' }} />;
}

export function DateLabel({ value, showUpdated = false }) {
  const { dateTime, t } = useLocale();
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  const formatted = dateTime.format(date);
  return <Box component="time" dateTime={date.toISOString()}>{showUpdated ? t('updatedAt', { date: formatted }) : formatted}</Box>;
}

function Entry({ title, children }) {
  const { t } = useLocale();
  return (
    <Box sx={{ minWidth: 0 }}>
      <Typography component="dt" variant="caption" color="text.secondary">{title}</Typography>
      <Typography component="dd" variant="body2" sx={{ m: 0, mt: 0.5, fontWeight: 600, overflowWrap: 'anywhere' }}>
        {children || t('emptyField')}
      </Typography>
    </Box>
  );
}

function TextBlock({ title, content }) {
  const { t } = useLocale();
  return (
    <Box>
      <Typography component="h4" variant="subtitle2" sx={{ mb: 0.5, fontWeight: 700 }}>{title}</Typography>
      <Typography variant="body2" color="text.secondary" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', lineHeight: 1.75 }}>
        {content || t('emptyField')}
      </Typography>
    </Box>
  );
}

function Section({ title, icon, children }) {
  return (
    <Paper component="section" variant="outlined" sx={{ p: { xs: 2, md: 2.5 }, minWidth: 0 }}>
      <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 2 }}>
        <Icon name={icon} sx={{ color: 'primary.main', fontSize: 20 }} />
        <Typography component="h3" variant="subtitle1" sx={{ fontWeight: 750 }}>{title}</Typography>
      </Stack>
      {children}
    </Paper>
  );
}

function Delivery({ request, latest, onSelect }) {
  const { t, valueLabel } = useLocale();
  const entry = currentDelivery(request);
  const progress = entry && entry.kind !== 'review' ? entry : null;
  const { notes, history, review } = progress ?? formalDeliveryNotes(request);
  const hasCurrentNotes = Boolean(progress || history || review);
  const entryLabels = { workspace: 'openWorkspace', trial: 'openTrial', review: 'openReviewDelivery' };
  return (
    <Section title={t('deliveryAndAcceptance')} icon="link">
      <Stack spacing={2}>
        {entry &&
          <Button href={entry.url} target="_blank" rel="noopener noreferrer" endIcon={<Icon name="external" />}
            variant={entry.kind === 'workspace' ? 'outlined' : 'contained'} sx={{ alignSelf: 'flex-start' }}>
            {t(entryLabels[entry.kind])}
          </Button>}
        {hasCurrentNotes && notes && <TextBlock title={t(progress ? 'currentProgress' : 'deliveryNotes')} content={notes} />}
        {review && <TextBlock title={t('independentReview')} content={review} />}
        {history &&
          <Box component="details" sx={{ color: 'text.secondary' }}>
            <Typography component="summary" variant="body2" sx={{ cursor: 'pointer' }}>{t('previousProgress')}</Typography>
            <Typography variant="body2" sx={{ mt: 1, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', lineHeight: 1.75 }}>
              {history}
            </Typography>
          </Box>}
        {latest ? (
          <Box sx={{ bgcolor: '#eef8f3', border: '1px solid #c8e8d8', p: 1.5, borderRadius: 2 }}>
            <Typography variant="subtitle2" sx={{ color: '#20583e', fontWeight: 750 }}>{t('latestAcceptedDelivery')}</Typography>
            <Typography variant="body2" sx={{ mt: 0.75, overflowWrap: 'anywhere' }}>{latest.title || t('untitled')}</Typography>
            <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 0.5 }}>
              {latest.id !== request.id
                ? <Button size="small" onClick={() => onSelect(latest.id)} sx={{ verticalAlign: 'baseline', minHeight: 30, px: 0, mr: 1 }}>#{latest.id}</Button>
                : <Box component="span" sx={{ mr: 1 }}>#{latest.id}</Box>}
              <DateLabel value={latest.updatedAt} showUpdated />
            </Typography>
            <Button size="small" href={latest.deliveryUrl} target="_blank" rel="noopener noreferrer" endIcon={<Icon name="external" />} sx={{ mt: 1, px: 0, color: '#20583e' }}>
              {t('openDelivery')}
            </Button>
          </Box>
        ) : !entry && (
          <Typography variant="body2" color="text.secondary">{t('noAcceptedDelivery')}</Typography>
        )}
        {request.status === '已交付' && request.deliveryUrl && latest?.id !== request.id &&
          <Button href={request.deliveryUrl} target="_blank" rel="noopener noreferrer" endIcon={<Icon name="external" />} sx={{ alignSelf: 'flex-start' }}>
            {t('openRequestDelivery')}
          </Button>}
        {request.isSimulation && <Typography variant="body2" color="text.secondary">{t('simulatedDelivery')}</Typography>}
        {!hasCurrentNotes && <TextBlock title={t('deliveryNotes')} content={notes} />}
        <TextBlock title={request.acceptance ? `${t('acceptanceLog')} · ${valueLabel(request.acceptance)}` : t('acceptanceLog')} content={request.acceptanceFeedback} />
      </Stack>
    </Section>
  );
}

function History({ request, family, onSelect }) {
  const { t, valueLabel } = useLocale();
  const other = family.filter(({ id }) => id !== request.id).sort(byRecentUpdate);
  return (
    <Section title={t('requestHistory')} icon="clock">
      {other.length ?
        <Stack component="ul" spacing={1} sx={{ m: 0, p: 0, listStyle: 'none' }}>
          {other.map((row) => (
            <Box component="li" key={row.id}>
              <Button
                fullWidth
                onClick={() => onSelect(row.id)}
                sx={{ minHeight: 60, px: 1.5, py: 1, textAlign: 'left', border: '1px solid', borderColor: 'divider', color: 'text.primary', justifyContent: 'space-between', gap: 1.25 }}
              >
                <Box sx={{ minWidth: 0 }}>
                  <Typography component="span" variant="caption" color="text.secondary" sx={{ display: 'block' }}>#{row.id} · {valueLabel(row.kind)}</Typography>
                  <Typography component="span" variant="body2" sx={{ fontWeight: 700, display: 'block', overflowWrap: 'anywhere' }}>{row.title || t('untitled')}</Typography>
                </Box>
                <Status value={displayedStatus(row)} />
              </Button>
            </Box>
          ))}
        </Stack>
        : <Typography variant="body2" color="text.secondary">{t('noRelatedRequests')}</Typography>}
    </Section>
  );
}

export function Detail({ request, root, family, onSelect, onFeedback, canAdd, mobile, mobileBack }) {
  const { t, valueLabel, peopleList } = useLocale();
  const step = nextStep(request);
  const people = (users) => users.length ? peopleList.format(users.map(({ name }) => name)) : t('nameUnknown');
  const child = request.id !== request.rootId;
  const latest = latestDelivery(family);
  return (
    <Stack spacing={2} sx={{ maxWidth: 1240, mx: 'auto' }}>
      <Button onClick={mobileBack} startIcon={<Icon name="back" />} sx={{ display: { xs: 'inline-flex', md: 'none' }, alignSelf: 'flex-start', px: 0.5 }}>
        {t('backToRequests')}
      </Button>
      <Paper
        component="section"
        variant="outlined"
        sx={{
          p: { xs: 2.25, sm: 3, lg: 3.5 }, position: 'relative', minWidth: 0,
          background: 'linear-gradient(115deg, #fff 35%, #f0f5ff 100%)',
        }}
      >
        <Stack direction="row" spacing={0.75} alignItems="center" useFlexGap flexWrap="wrap" sx={{ mb: 1.5 }}>
          <Typography variant="caption" sx={{ color: 'text.secondary', fontWeight: 700, mr: 0.75 }}>#{request.id}</Typography>
          <Kind value={request.kind} />
          <Status value={displayedStatus(request)} />
        </Stack>
        <Typography component="h2" data-workbench-detail-title tabIndex={-1} sx={{ fontSize: { xs: 24, sm: 31, lg: 36 }, fontWeight: 800, lineHeight: 1.25, overflowWrap: 'anywhere', '&:focus': { outline: 'none' } }}>
          {request.title || t('untitled')}
        </Typography>
        <Stack direction="row" spacing={1.5} useFlexGap flexWrap="wrap" alignItems="center" sx={{ mt: 1.25 }}>
          <Typography component="span" variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>{request.customer || t('customerUnknown')}</Typography>
          {child && (root ?
            <Button size="small" onClick={() => onSelect(root.id)} startIcon={<Icon name="link" />} sx={{ minHeight: 36 }}>{t('rootRequest', { id: root.id })}</Button>
            : <Typography variant="caption" color="text.secondary">{t('rootNotVisible')}</Typography>)}
          <Typography variant="caption" color="text.secondary"><DateLabel value={request.updatedAt} showUpdated /></Typography>
        </Stack>
        <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap" sx={{ mt: 2 }}>
          {canAdd && <Button variant="contained" onClick={onFeedback} startIcon={<Icon name="feedback" />}>{t('submitFeedback')}</Button>}
          <Button
            variant="outlined"
            href={mobile ? `/k/m/${appId}/show?record=${request.id}` : `/k/${appId}/show#record=${request.id}`}
            target="_blank"
            rel="noopener noreferrer"
            endIcon={<Icon name="external" />}
          >
            {t('openRecord')}
          </Button>
        </Stack>
      </Paper>
      <Paper component="section" variant="outlined" sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: '1fr 1.3fr' }, overflow: 'hidden', minWidth: 0 }}>
        <Box sx={{ p: { xs: 2, md: 2.5 }, borderRight: { md: '1px solid #dce4f0' }, borderBottom: { xs: '1px solid #dce4f0', md: 0 } }}>
          <Typography variant="overline" color="text.secondary" sx={{ lineHeight: 1.5 }}>{t('currentAssignee')}</Typography>
          <Typography sx={{ fontWeight: 750, mt: 0.5, overflowWrap: 'anywhere' }}>
            {request.status === '已交付' && !request.assignees.length ? t('workflowComplete') : people(request.assignees)}
          </Typography>
        </Box>
        <Box sx={{ p: { xs: 2, md: 2.5 }, bgcolor: '#f6f9ff' }}>
          <Stack direction="row" spacing={0.75} alignItems="center">
            <Icon name="next" sx={{ color: 'primary.main', fontSize: 18 }} />
            <Typography variant="overline" color="text.secondary" sx={{ lineHeight: 1.5 }}>{t('nextStep')}</Typography>
          </Stack>
          <Typography sx={{ fontWeight: 750, mt: 0.5 }}>{valueLabel(step.title)}</Typography>
          {step.hints.length > 0 && <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>{peopleList.format(step.hints.map(valueLabel))}</Typography>}
          {step.role && <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.75, overflowWrap: 'anywhere' }}>{valueLabel(step.role)} · {people(step.people)}</Typography>}
        </Box>
      </Paper>
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', lg: 'minmax(0, 1.15fr) minmax(0, 0.85fr)' }, gap: 2, alignItems: 'start' }}>
        <Stack spacing={2} sx={{ minWidth: 0 }}>
          <Section title={t('requestScope')} icon="file">
            <Stack spacing={2}>
              <TextBlock title={t('businessRequest')} content={request.description} />
              <TextBlock title={t('acceptanceCriteria')} content={request.criteria} />
              <Box component="dl" sx={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 1.5, m: 0 }}>
                <Entry title={t('requestOwner')}>{people(request.requestOwners)}</Entry>
                <Entry title={t('acceptanceOwner')}>{people(request.acceptanceOwners)}</Entry>
                <Entry title={t('accessHandoff')}>{valueLabel(request.handoff)}</Entry>
                <Entry title={t('targetEnvironment')}>
                  {request.targetUrl && <Button size="small" href={request.targetUrl} target="_blank" rel="noopener noreferrer" endIcon={<Icon name="external" />} sx={{ my: -0.5, px: 0, minHeight: 36 }}>{t('openEnvironment')}</Button>}
                </Entry>
              </Box>
            </Stack>
          </Section>
          <History request={request} family={family} onSelect={onSelect} />
        </Stack>
        <Delivery request={request} latest={latest} onSelect={onSelect} />
      </Box>
    </Stack>
  );
}
