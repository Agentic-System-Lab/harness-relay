import { navigate } from '../App';
import type { Messages } from '../i18n';
import { BoardIcon, FolderPlusIcon, ZapIcon } from './icons';
import type { MenuItem } from './MenuButton';

/**
 * What the ▾ beside New chat offers, in the sidebar and on the home page alike (design 8.4): New project,
 * New automation and New group, each with a line on what it is for.
 */
export function createItems(t: Messages, on: { newProject: () => void; newGroup: () => void }): MenuItem[] {
  return [
    { key: 'project', label: t.sidebar.newProject, hint: t.sidebar.newProjectHint, icon: <BoardIcon size={16} />, onSelect: on.newProject },
    {
      key: 'schedule',
      label: t.sidebar.newSchedule,
      hint: t.sidebar.newScheduleHint,
      icon: <ZapIcon size={16} />,
      onSelect: () => navigate({ page: 'schedule' }),
    },
    { key: 'group', label: t.sidebar.newGroup, hint: t.sidebar.newGroupHint, icon: <FolderPlusIcon size={16} />, onSelect: on.newGroup },
  ];
}
