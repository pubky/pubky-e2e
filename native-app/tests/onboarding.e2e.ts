import { test, expect } from '../fixtures/test.ts';
import { settings } from '../settings.ts';

test('new account completes profile, interests and follow onboarding', async (fixtures) => {
  const { pilot, screen } = fixtures;
  await pilot.start('onboarding');
  if (settings.useAi) {
    await fixtures.agent.act('Sign in with Pubky Ring and create a profile with the name {name}. Continue until the Tags of interest step is shown.', {
      params: { name: 'Pilot Newcomer' },
    });
    await expect(screen.getByText('Tags of interest.')).toBeVisible();
    await fixtures.agent.act('Choose bitcoin as an interest, continue to follow suggestions, and follow the suggested Fixture Author. Stay on the follow suggestions step.');
    await expect(screen.getByTestId('follow.ihgjy51fdnaingcp8rum1omfzd6p8bhm7usune41grd97dho5cwy')).toHaveText('Following');
    await fixtures.agent.act('Finish onboarding and leave the welcome screen open.');
    await expect(screen.getByText('Welcome to Pubky!')).toBeVisible();
    await expect(screen.getByTestId('welcome.name')).toHaveText('Pilot Newcomer');
    await fixtures.agent.act('Choose Explore to close the welcome screen and reach Home.');
    await expect(screen.getByTestId('home.compose')).toBeVisible();
    await expect(screen.getByTestId('welcome.explore')).not.toBeVisible();
    return;
  }
  await screen.getByTestId('signIn.button').tap();
  await expect(screen.getByText('Create your profile.')).toBeVisible();
  await screen.getByTestId('editProfile.name').fill('Pilot Newcomer');
  await screen.getByTestId('editProfile.name').press('Enter');
  await screen.scrollUntilVisible(screen.getByTestId('editProfile.save'));
  await screen.getByTestId('editProfile.save').tap();

  await expect(screen.getByText('Tags of interest.')).toBeVisible();
  await screen.getByTestId('onboarding.interest.bitcoin').tap();
  await screen.scrollUntilVisible(screen.getByTestId('onboarding.continue'));
  await screen.getByTestId('onboarding.continue').tap();

  await expect(screen.getByText('Follow your best matches.')).toBeVisible();
  const follow = screen.getByTestId('follow.ihgjy51fdnaingcp8rum1omfzd6p8bhm7usune41grd97dho5cwy');
  await screen.scrollUntilVisible(follow);
  await follow.tap();
  await expect(follow).toHaveText('Following');
  await screen.scrollUntilVisible(screen.getByTestId('onboarding.finish'));
  await screen.getByTestId('onboarding.finish').tap();

  await expect(screen.getByText('Welcome to Pubky!')).toBeVisible();
  await expect(screen.getByTestId('welcome.name')).toHaveText('Pilot Newcomer');
  await screen.getByTestId('welcome.explore').tap();
  await expect(screen.getByTestId('home.compose')).toBeVisible();
  await expect(screen.getByTestId('welcome.explore')).not.toBeVisible();
});
