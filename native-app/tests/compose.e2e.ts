import { test, expect } from '../fixtures/test.ts';
import { settings } from '../settings.ts';

test('publishes a text post visible in the feed and own profile', async (fixtures) => {
  const { pilot, screen } = fixtures;
  const postText = 'Pubky native pilot post 314159';
  await pilot.start('restored');

  if (settings.useAi) {
    await fixtures.agent.act('Compose and publish a new text post containing exactly {postText}.', {
      params: { postText },
      maxSteps: 12,
      maxModelCalls: 12,
    });
  } else {
    await screen.getByTestId('home.compose').tap();
    // SwiftUI exposes the toolbar's test ID on both its wrapper and button.
    const publish = screen.getByRole('button', 'Post');
    await expect(publish).not.toBeEnabled();
    await screen.getByTestId('composer.text').fill(postText);
    await expect(publish).toBeEnabled();
    await publish.tap();
  }

  // These assertions also verify the agent's outcome and confirm its replay entry.
  await expect(screen.getByTestId('screen.home').getByText(postText)).toBeVisible();
  await expect(screen.getByTestId('composer.text')).not.toBeVisible();
  if (settings.useAi) {
    await fixtures.agent.act('Open your own profile from the Home screen.');
  } else {
    await screen.getByTestId('home.profile').tap();
  }
  await expect(screen.getByTestId('profile.name')).toHaveText('Satoshi');
  await expect(screen.getByTestId('screen.profile').getByText(postText)).toBeVisible();
});
