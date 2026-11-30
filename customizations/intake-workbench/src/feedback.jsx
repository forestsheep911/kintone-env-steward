import React, { useRef, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import FormControlLabel from '@mui/material/FormControlLabel';
import Radio from '@mui/material/Radio';
import RadioGroup from '@mui/material/RadioGroup';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { feedbackKinds, mayAddRecords, submitFeedback } from './intake.js';

const kindHints = {
  缺陷: '现有功能未按约定运行',
  新增需求: '增加能力或调整范围',
};

export function Feedback({ root, kintone, mobile, container, onClose, onCreated, onCheck }) {
  const [kind, setKind] = useState(feedbackKinds[0]);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [uncertain, setUncertain] = useState(false);
  const submitting = useRef(false);

  async function handleSubmit(event) {
    event.preventDefault();
    if (submitting.current || uncertain || !title.trim() || !description.trim()) return;

    submitting.current = true;
    setSaving(true);
    setError('');
    try {
      if (!await mayAddRecords(kintone, mobile)) {
        setError('当前会话无法新建工单。');
        return;
      }
      const id = await submitFeedback(kintone, root, { kind, title, description });
      onCreated(id);
    } catch {
      setUncertain(true);
      setError('未能确认提交结果。请刷新列表并查找这条反馈。');
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      aria-labelledby="intake-feedback-title"
      onClose={() => { if (!submitting.current) onClose(); }}
      container={container}
      fullWidth
      maxWidth="sm"
      slotProps={{ paper: { sx: { m: { xs: 1.5, sm: 3 }, width: { xs: 'calc(100% - 24px)', sm: 'calc(100% - 48px)' } } } }}
    >
      <Box component="form" onSubmit={handleSubmit} sx={{ minWidth: 0 }} aria-busy={saving}>
        <DialogTitle id="intake-feedback-title" sx={{ fontWeight: 800, pb: 1 }}>提交反馈</DialogTitle>
        <DialogContent sx={{ pt: '6px !important' }}>
          <Stack spacing={2}>
            <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
              关联原单 #{root.id} · {root.title}
            </Typography>
            <RadioGroup name="feedback-kind" aria-label="反馈类型" value={kind} onChange={(event) => setKind(event.target.value)}>
              <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' }, gap: 1 }}>
                {feedbackKinds.map((item) => (
                  <FormControlLabel
                    key={item}
                    value={item}
                    control={<Radio size="small" />}
                    label={<Box sx={{ py: 1 }}>
                      <Typography variant="body2" sx={{ fontWeight: 700 }}>{item}</Typography>
                      <Typography variant="caption" color="text.secondary">{kindHints[item]}</Typography>
                    </Box>}
                    disabled={saving}
                    sx={{ m: 0, border: '1px solid', borderColor: kind === item ? 'primary.main' : 'divider', borderRadius: 2 }}
                  />
                ))}
              </Box>
            </RadioGroup>
            <TextField label="反馈标题" required fullWidth disabled={saving} value={title} onChange={(event) => setTitle(event.target.value)} />
            <TextField label="反馈说明" required fullWidth multiline minRows={3} maxRows={8} disabled={saving} value={description} onChange={(event) => setDescription(event.target.value)} />
            {error && <Alert severity="error">{error}</Alert>}
          </Stack>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2.5 }}>
          <Button onClick={uncertain ? onCheck : onClose} disabled={saving}>{uncertain ? '关闭并刷新' : '取消'}</Button>
          <Button type="submit" variant="contained" loading={saving} disabled={uncertain || !title.trim() || !description.trim()}>提交反馈</Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
}
