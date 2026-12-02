import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from './App';

function getPartyHp(name: string): number | undefined {
  const stored = localStorage.getItem('dnd_init_party_v1');
  if (!stored) return undefined;
  const party = JSON.parse(stored) as Array<{ name: string; currentHp: number }>;
  return party.find((member) => member.name === name)?.currentHp;
}

describe('App integration', () => {
  it('renders the header and the empty combat table', async () => {
    render(<App />);

    expect(screen.getByText('IniTracker')).toBeInTheDocument();
    expect(await screen.findByText('Боевой стол пуст')).toBeInTheDocument();
  });

  it('opens a party modal with focus inside and closes it by Escape', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole('button', { name: /\+ Партия/ }));

    const dialog = await screen.findByRole('dialog', { name: 'Добавить героев партии в бой' });
    expect(document.body.style.overflow).toBe('hidden');
    await waitFor(() => {
      expect(dialog.contains(document.activeElement)).toBe(true);
    });

    fireEvent.keyDown(document, { key: 'Escape' });

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(document.body.style.overflow).toBe('');
  });

  it('synchronizes party HP with the active combatant', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole('button', { name: /\+ Партия/ }));
    await user.click(await screen.findByRole('button', { name: /Добавить всех/ }));
    await user.click(await screen.findByRole('button', { name: /НАЧАТЬ БОЙ/ }));

    const damageButtons = await screen.findAllByRole('button', { name: '-5' });
    expect(damageButtons.length).toBeGreaterThan(0);
    await user.click(damageButtons[0]);

    await waitFor(() => {
      expect(getPartyHp('Элиас Ночной Ветер')).toBe(16);
    });

    const header = screen.getByRole('banner');
    const partyTab = within(header).getAllByRole('button', { name: /Партия/ })[0];
    await user.click(partyTab);

    expect(await screen.findByText('16/21')).toBeInTheDocument();
  });

  it('rolls initiative when adding a party hero from the party tab to an active fight', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole('button', { name: /\+ Партия/ }));
    await user.click(await screen.findByRole('button', { name: /Добавить всех/ }));
    await user.click(await screen.findByRole('button', { name: /НАЧАТЬ БОЙ/ }));

    const before = JSON.parse(localStorage.getItem('dnd_init_combat_v1')!);
    const beforeIds = new Set(before.combatants.map((combatant: { id: string }) => combatant.id));

    const header = screen.getByRole('banner');
    const partyTab = within(header).getAllByRole('button', { name: /Партия/ })[0];
    await user.click(partyTab);

    const addButtons = await screen.findAllByRole('button', { name: /\+ В бой/ });
    await user.click(addButtons[0]);

    await waitFor(() => {
      const after = JSON.parse(localStorage.getItem('dnd_init_combat_v1')!);
      const added = after.combatants.find(
        (combatant: { id: string }) => !beforeIds.has(combatant.id)
      );
      expect(added).toBeDefined();
      expect(added.initiative).toBeGreaterThan(added.initiativeModifier);
    });
  });

  it('applies data changes coming from another tab', async () => {
    render(<App />);
    await screen.findByText('Боевой стол пуст');

    const header = screen.getByRole('banner');
    expect(within(header).getAllByRole('button', { name: /Бестиарий\s*4/ }).length).toBeGreaterThan(0);

    localStorage.setItem('dnd_init_templates_v1', '[]');
    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: 'dnd_init_templates_v1',
          newValue: '[]',
          storageArea: localStorage,
        })
      );
    });

    await waitFor(() => {
      expect(within(header).getAllByRole('button', { name: /Бестиарий\s*0/ }).length).toBeGreaterThan(0);
    });
  });

  it('restores condition durations after a remount using persisted turn history', async () => {
    const user = userEvent.setup();
    const firstRender = render(<App />);

    await user.click(await screen.findByRole('button', { name: /\+ Партия/ }));
    await user.click(await screen.findByRole('button', { name: /Добавить всех/ }));
    await user.click(await screen.findByRole('button', { name: /НАЧАТЬ БОЙ/ }));

    const initialState = JSON.parse(localStorage.getItem('dnd_init_combat_v1')!);
    const targetId = initialState.combatants[initialState.currentTurnIndex].id;

    const statusButtons = await screen.findAllByRole('button', { name: 'Добавить состояние' });
    await user.click(statusButtons[0]);
    const dialog = await screen.findByRole('dialog', { name: /Добавить состояние/ });
    await user.click(within(dialog).getByRole('button', { name: /Отравлен/ }));
    await user.click(within(dialog).getByRole('button', { name: /2 раунда/ }));
    await user.click(within(dialog).getByRole('button', { name: /Наложить статус/ }));

    await user.click(screen.getByRole('button', { name: /След\. ход/ }));

    await waitFor(() => {
      const state = JSON.parse(localStorage.getItem('dnd_init_combat_v1')!);
      expect(state.turnHistory).toHaveLength(1);
      const previous = state.combatants.find((combatant: { id: string }) => combatant.id === targetId);
      expect(previous.conditions[0].roundsRemaining).toBe(1);
    });

    firstRender.unmount();
    render(<App />);

    const previousTurn = await screen.findByTitle('Предыдущий ход');
    await user.click(previousTurn);

    await waitFor(() => {
      const state = JSON.parse(localStorage.getItem('dnd_init_combat_v1')!);
      const current = state.combatants[state.currentTurnIndex];
      expect(current.id).toBe(targetId);
      expect(current.conditions[0].roundsRemaining).toBe(2);
    });
  });

  it('heals out-of-combat party members during long rest even while another hero is fighting', async () => {
    const user = userEvent.setup();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    localStorage.setItem(
      'dnd_init_party_v1',
      JSON.stringify([
        {
          id: 'hero-a',
          name: 'Торин',
          maxHp: 28,
          currentHp: 10,
          armorClass: 18,
          initiativeModifier: 0,
        },
        {
          id: 'hero-b',
          name: 'Элиас',
          maxHp: 21,
          currentHp: 5,
          armorClass: 15,
          initiativeModifier: 4,
        },
      ])
    );

    render(<App />);

    // Add only Торин to combat
    await user.click(await screen.findByRole('button', { name: /\+ Партия/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Добавить героев партии в бой' });
    const rowButtons = within(dialog).getAllByRole('button', { name: /В бой/ });
    await user.click(rowButtons[0]);
    const closeButtons = within(dialog).getAllByRole('button', { name: 'Закрыть' });
    await user.click(closeButtons[closeButtons.length - 1]);

    // Switch to Party tab and click "Хил всех"
    const header = screen.getByRole('banner');
    const partyTab = within(header).getAllByRole('button', { name: /Партия/ })[0];
    await user.click(partyTab);

    await user.click(await screen.findByRole('button', { name: /Хил всех/ }));

    await waitFor(() => {
      expect(getPartyHp('Торин')).toBe(28);
      expect(getPartyHp('Элиас')).toBe(21);
    });
  });

  it('preserves text armorClass when adding a creature from the bestiary to combat', async () => {
    const user = userEvent.setup();
    localStorage.setItem(
      'dnd_init_templates_v1',
      JSON.stringify([
        {
          id: 'tpl-shielded',
          name: 'Латник со щитом',
          type: 'enemy',
          maxHp: 22,
          armorClass: '18 (щит)',
          initiativeModifier: 1,
          tags: ['Гуманоид'],
          notes: '',
          createdAt: 1,
        },
      ])
    );

    render(<App />);
    const header = screen.getByRole('banner');
    const bestiaryTab = within(header).getAllByRole('button', { name: /Бестиарий/ })[0];
    await user.click(bestiaryTab);

    await user.click(await screen.findByRole('button', { name: /\+ В бой/ }));
    const dialog = await screen.findByRole('dialog', { name: /Добавить в бой/ });
    await user.click(within(dialog).getByRole('button', { name: /Добавить в бой/ }));

    await waitFor(() => {
      const combat = JSON.parse(localStorage.getItem('dnd_init_combat_v1')!);
      expect(combat.combatants[0].armorClass).toBe('18 (щит)');
    });
  });
});
