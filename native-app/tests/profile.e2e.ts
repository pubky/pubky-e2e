import { test, expect } from '../fixtures/test.ts';
import { settings } from '../settings.ts';

test('edits profile name and bio and reopens the saved values', {
  agentContext: 'On this iOS form, submit the single-line Name field with Enter before moving to Bio, so the keyboard does not cover Bio. Bio is multiline. To end Bio editing, focus Name and press Enter. The floating bottom navigation may cover Save Profile: scroll the form until Save is above that bar before tapping it.',
}, async (fixtures) => {
  const { pilot, screen } = fixtures;
  await pilot.start('restored');
  if (settings.useAi) {
    await fixtures.agent.act('Open your own profile and edit it. Set the name to {name} and bio to {bio}, save the profile, and return to your profile page.', {
      params: { name: 'Pilot Explorer', bio: 'Local native app pilot profile' },
    });
    await expect(screen.getByTestId('profile.name')).toHaveText('Pilot Explorer');
    await fixtures.agent.act('Reopen Edit profile to inspect the saved fields.');
    await expect(screen.getByTestId('editProfile.name')).toHaveValue('Pilot Explorer');
    await expect(screen.getByTestId('editProfile.bio')).toHaveValue('Local native app pilot profile');
    return;
  }
  await screen.getByTestId('home.profile').tap();
  await expect(screen.getByTestId('profile.name')).toHaveText('Satoshi');
  await screen.getByTestId('profile.editProfile').tap();
  await screen.getByTestId('editProfile.name').fill('Pilot Explorer');
  await screen.getByTestId('editProfile.name').press('Enter');
  await screen.getByTestId('editProfile.bio').tap();
  await expect(screen.getByTestId('editProfile.bio')).toBeFocused();
  await screen.getByTestId('editProfile.bio').fill('Local native app pilot profile');
  await screen.getByTestId('editProfile.name').press('Enter');
  await screen.scrollUntilVisible(screen.getByTestId('editProfile.save'));
  // Visibility alone can leave Save partly under the floating navigation bar.
  await screen.getByTestId('screen.editProfile').swipe({ direction: 'down', momentum: 'slow' });
  await expect(screen.getByTestId('editProfile.save')).toBeEnabled();
  await screen.getByTestId('editProfile.save').tap();

  await expect(screen.getByTestId('profile.name')).toHaveText('Pilot Explorer');
  await screen.getByTestId('profile.editProfile').tap();
  await expect(screen.getByTestId('editProfile.name')).toHaveValue('Pilot Explorer');
  await expect(screen.getByTestId('editProfile.bio')).toHaveValue('Local native app pilot profile');
});
