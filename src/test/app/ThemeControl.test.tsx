import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ThemeControl, useTheme } from '../../app/ThemeControl';

function ThemeHarness() {
  const { dark, preference, setPreference } = useTheme();
  return (
    <>
      <ThemeControl preference={preference} onPreferenceChange={setPreference} />
      <output aria-label="Effective theme">{dark ? 'dark' : 'light'}</output>
    </>
  );
}

function mockSystemTheme(dark: boolean) {
  const media = {
    matches: dark,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  vi.spyOn(window, 'matchMedia').mockReturnValue(media as unknown as MediaQueryList);
  return {
    media,
    change: (matches: boolean) => act(() => {
      media.matches = matches;
      for (const [, listener] of media.addEventListener.mock.calls) listener();
    }),
  };
}

beforeEach(() => {
  localStorage.clear();
  document.documentElement.classList.remove('dark');
  document.documentElement.style.colorScheme = '';
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  document.documentElement.classList.remove('dark');
  document.documentElement.style.colorScheme = '';
});

describe('ThemeControl', () => {
  it('defaults to system and responds to OS changes without changing the saved preference', () => {
    const system = mockSystemTheme(false);
    render(<ThemeHarness />);

    expect(screen.getByRole('combobox', { name: 'Theme' })).toHaveValue('system');
    expect(document.documentElement.style.colorScheme).toBe('light');
    expect(localStorage.getItem('miaogit-theme')).toBe('system');

    system.change(true);
    expect(screen.getByLabelText('Effective theme')).toHaveTextContent('dark');
    expect(document.documentElement).toHaveClass('dark');
    expect(document.documentElement.style.colorScheme).toBe('dark');
    expect(localStorage.getItem('miaogit-theme')).toBe('system');

    system.change(false);
    expect(document.documentElement).not.toHaveClass('dark');
    expect(document.documentElement.style.colorScheme).toBe('light');
    expect(localStorage.getItem('miaogit-theme')).toBe('system');
  });

  it('keeps an explicit override until system is selected again', () => {
    const system = mockSystemTheme(true);
    render(<ThemeHarness />);
    const selector = screen.getByRole('combobox', { name: 'Theme' });

    fireEvent.change(selector, { target: { value: 'light' } });
    system.change(false);
    system.change(true);
    expect(document.documentElement).not.toHaveClass('dark');
    expect(localStorage.getItem('miaogit-theme')).toBe('light');

    fireEvent.change(selector, { target: { value: 'dark' } });
    system.change(false);
    expect(document.documentElement).toHaveClass('dark');
    expect(localStorage.getItem('miaogit-theme')).toBe('dark');

    fireEvent.change(selector, { target: { value: 'system' } });
    expect(document.documentElement).not.toHaveClass('dark');
    expect(localStorage.getItem('miaogit-theme')).toBe('system');
  });

  it.each(['light', 'dark'] as const)('retains an existing %s preference on startup', (preference) => {
    localStorage.setItem('miaogit-theme', preference);
    mockSystemTheme(preference === 'light');
    const mounted = render(<ThemeHarness />);

    expect(screen.getByRole('combobox', { name: 'Theme' })).toHaveValue(preference);
    expect(document.documentElement.style.colorScheme).toBe(preference);
    mounted.unmount();
    render(<ThemeHarness />);
    expect(screen.getByRole('combobox', { name: 'Theme' })).toHaveValue(preference);
  });

  it('removes its OS subscription on unmount', () => {
    const { media } = mockSystemTheme(false);
    const mounted = render(<ThemeHarness />);
    const listener = media.addEventListener.mock.calls[0][1];
    expect(media.addEventListener).toHaveBeenCalledWith('change', listener);

    mounted.unmount();
    expect(media.removeEventListener).toHaveBeenCalledWith('change', listener);
  });

  it('supports legacy OS subscriptions in Safari and cleans them up', () => {
    const media = { matches: false, addListener: vi.fn(), removeListener: vi.fn() };
    vi.spyOn(window, 'matchMedia').mockReturnValue(media as unknown as MediaQueryList);
    const mounted = render(<ThemeHarness />);
    const listener = media.addListener.mock.calls[0][0];

    act(() => {
      media.matches = true;
      listener();
    });
    expect(document.documentElement).toHaveClass('dark');
    mounted.unmount();
    expect(media.removeListener).toHaveBeenCalledWith(listener);
  });
});
