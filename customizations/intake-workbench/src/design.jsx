import React from 'react';
import { createTheme } from '@mui/material/styles';
import SvgIcon from '@mui/material/SvgIcon';

export const theme = createTheme({
  palette: {
    primary: { main: '#2856bd', dark: '#193d91' },
    background: { default: '#f3f6fb', paper: '#ffffff' },
    text: { primary: '#152442', secondary: '#53627b' },
    divider: '#dce4f0',
  },
  shape: { borderRadius: 12 },
  typography: {
    fontFamily: '"PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", system-ui, sans-serif',
    button: { textTransform: 'none', fontWeight: 700 },
  },
  components: {
    MuiButton: { defaultProps: { disableElevation: true }, styleOverrides: { root: { minHeight: 40 } } },
    MuiChip: { styleOverrides: { root: { fontWeight: 650 }, label: { paddingInline: 10 } } },
    MuiPaper: { defaultProps: { elevation: 0 } },
  },
});

const paths = {
  inbox: 'M4 4h16l2 10v5a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-5L4 4Zm-2 10h6l2 3h4l2-3h6',
  search: 'm21 21-4.2-4.2m2.2-5.3a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0Z',
  plus: 'M12 5v14M5 12h14',
  refresh: 'M20 7v5h-5M4 17v-5h5m-4 0a7 7 0 0 1 12-5l3 5m-1 0a7 7 0 0 1-12 5l-3-5',
  next: 'M4 12h15m-6-6 6 6-6 6',
  chevron: 'm9 18 6-6-6-6',
  back: 'M20 12H5m6 6-6-6 6-6',
  external: 'M13 5h6v6m0-6-8 8m5 0v5a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1h5',
  feedback: 'M4 5h16v12H9l-5 4V5Zm4 4h8m-8 4h5',
  link: 'm9 15 6-6m-2-3 2-2a3.5 3.5 0 1 1 5 5l-2 2m-7 7-2 2a3.5 3.5 0 1 1-5-5l2-2',
  check: 'm5 12 5 5L20 7',
  close: 'm6 6 12 12M18 6 6 18',
  clock: 'M12 7v5l3 2m6-2a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z',
  file: 'M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8l-5-5Zm0 0v5h5M9 12h6m-6 4h6',
};

export function Icon({ name, ...props }) {
  return <SvgIcon {...props}><path d={paths[name]} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" /></SvgIcon>;
}
