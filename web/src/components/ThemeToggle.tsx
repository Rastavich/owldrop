import { setTheme, useTheme } from '../theme';
import Icon from './Icon';

export default function ThemeToggle() {
  const other = useTheme() === 'dark' ? 'light' : 'dark';
  const label = `Switch to ${other} theme`;
  return (
    <button className="btn quiet sm square" aria-label={label} title={label} onClick={() => setTheme(other)}>
      <Icon name={other === 'light' ? 'sun' : 'moon'} size={16} />
    </button>
  );
}
