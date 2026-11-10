export type Scenario = 'onboarding' | 'restored';

// Platform differences belong here; the journeys describe shared behavior.
export function launchArguments(platform: string, scenario: Scenario): string[] {
  if (platform === 'ios') {
    return scenario === 'onboarding'
      ? ['-uiFixture', 'authenticated', '-uiNewAccount']
      : ['-uiFixture', 'restored'];
  }
  throw new Error('Android fixture adapter is not implemented yet. Add equivalent offline fixture launch arguments here before enabling Android.');
}
