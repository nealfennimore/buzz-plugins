{
  description = "Plugins for Buzz Desktop";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs =
    { self, nixpkgs }:
    let
      systems = [
        "x86_64-linux"
        "aarch64-linux"
        "aarch64-darwin"
      ];
      eachSystem = make: nixpkgs.lib.genAttrs systems (system: make nixpkgs.legacyPackages.${system});
    in
    {
      # One folder for each plugin, with the settings in it. `plugins` is a
      # list of plugin names. An empty list renders each plugin.
      lib.render =
        {
          pkgs,
          settings,
          plugins ? [ ],
        }:
        pkgs.runCommand "buzz-plugins"
          {
            nativeBuildInputs = [ pkgs.nodejs ];
            settings = builtins.toJSON settings;
            passAsFile = [ "settings" ];
          }
          ''
            node ${self}/render.mjs --settings "$settingsPath" --out "$out" ${nixpkgs.lib.escapeShellArgs plugins}
          '';

      checks = eachSystem (pkgs: rec {
        # All checks in one build.
        default = pkgs.linkFarm "buzz-plugins-checks" { inherit tests privacy render; };

        tests =
          pkgs.runCommand "buzz-plugins-tests"
            {
              nativeBuildInputs = [
                pkgs.gitMinimal
                pkgs.nodejs
              ];
            }
            ''
              cd ${self}
              node --test tests/*.test.mjs
              touch "$out"
            '';

        # The private text of a person or an installation, and secrets.
        privacy =
          pkgs.runCommand "buzz-plugins-privacy"
            {
              nativeBuildInputs = [
                pkgs.nodejs
                pkgs.gitleaks
              ];
            }
            ''
              node ${self}/check/privacy.mjs ${self}
              gitleaks dir --no-banner --redact ${self}
              touch "$out"
            '';

        render = self.lib.render {
          inherit pkgs;
          settings = builtins.fromJSON (builtins.readFile ./settings.example.json);
        };
      });

      # Reads each commit, not only the files of the last one.
      apps = eachSystem (pkgs: {
        check-history = {
          type = "app";
          meta.description = "Check each commit for private text";
          program = nixpkgs.lib.getExe (
            pkgs.writeShellApplication {
              name = "check-history";
              runtimeInputs = [
                pkgs.git
                pkgs.gitleaks
                pkgs.nodejs
              ];
              text = ''
                # Both scanners read the same commits.
                revision=HEAD
                terms=()
                while [ "$#" -gt 0 ]; do
                  case "$1" in
                    --terms) terms=(--terms "$2"); shift 2 ;;
                    *) revision="$1"; shift ;;
                  esac
                done
                commit="$(git rev-parse --verify --end-of-options "$revision^{commit}")"
                node ${self}/check/privacy.mjs "''${terms[@]}" --history "$commit"
                gitleaks git --no-banner --redact --log-opts="--full-history $commit" .
              '';
            }
          );
        };
      });
    };
}
