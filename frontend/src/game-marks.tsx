import type { JSX } from 'preact';

const gameIcons = {
  minecraft: '/game-icons/minecraft.png',
  vrising: '/game-icons/vrising.jpg',
  valheim: '/game-icons/valheim.jpg',
  terraria: '/game-icons/terraria.jpg',
  palworld: '/game-icons/palworld.jpg',
  satisfactory: '/game-icons/satisfactory.jpg',
  project_zomboid: '/game-icons/project_zomboid.jpg',
  seven_days_to_die: '/game-icons/seven_days_to_die.jpg',
  rust: '/game-icons/rust.jpg',
  sons_of_the_forest: '/game-icons/sons_of_the_forest.jpg',
  factorio: '/game-icons/factorio.jpg',
  dont_starve_together: '/game-icons/dont_starve_together.jpg',
  vintage_story: '/game-icons/vintage_story.png',
  hytale: '/game-icons/hytale.png',
} as const;

export type GameMarkId = keyof typeof gameIcons;

export function GameMark({
  game,
  size = 34,
}: {
  game: GameMarkId;
  size?: number;
}): JSX.Element {
  return (
    <img
      class={`game-mark game-mark--${game}`}
      src={gameIcons[game]}
      width={size}
      height={size}
      style={{ width: size, height: size, borderRadius: '15%' }}
      alt=""
      aria-hidden="true"
      decoding="async"
    />
  );
}

export function gameMarkForSoftware(software: string, kind?: string): GameMarkId | null {
  if (kind !== undefined && Object.hasOwn(gameIcons, kind)) return kind as GameMarkId;
  if (/palworld/iu.test(software)) return 'palworld';
  if (/v\s*rising/iu.test(software)) return 'vrising';
  if (/valheim/iu.test(software)) return 'valheim';
  if (/terraria|tmodloader/iu.test(software)) return 'terraria';
  if (/satisfactory/iu.test(software)) return 'satisfactory';
  if (/project\s*zomboid|\bzomboid\b/iu.test(software)) return 'project_zomboid';
  if (/7\s*days\s*to\s*die|7dtd|7d2d/iu.test(software)) return 'seven_days_to_die';
  if (/\brust\b|rustdedicated/iu.test(software)) return 'rust';
  if (/sons\s*of\s*the\s*forest|sonsoftheforest/iu.test(software)) return 'sons_of_the_forest';
  if (/factorio/iu.test(software)) return 'factorio';
  if (/don.?t\s*starve|donotstarve/iu.test(software)) return 'dont_starve_together';
  if (/vintage\s*story|vintagestory/iu.test(software)) return 'vintage_story';
  if (/hytale/iu.test(software)) return 'hytale';
  if (/minecraft|pumpkin|calcite|paper|purpur|folia|leaves|fabric|vanilla|spigot|bukkit|forge|quilt|pufferfish/iu.test(software)) {
    return 'minecraft';
  }
  return null;
}
