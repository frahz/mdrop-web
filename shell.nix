{
  pkgs ? import <nixpkgs> { },
}:
pkgs.mkShellNoCC {
  packages = [
    pkgs.pnpm
    pkgs.astro-language-server
    pkgs.typescript-language-server
    pkgs.nodejs-slim_24
  ];

  ASTRO_TELEMETRY_DISABLED = 1;
}
