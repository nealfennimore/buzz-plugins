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
      # A folder in `programs/` with the code that the programs share.
      programSource =
        folder:
        nixpkgs.lib.fileset.toSource {
          root = ./programs;
          fileset = nixpkgs.lib.fileset.unions [
            folder
            ./programs/common
          ];
        };
      # GitHub Actions uses the same flag. Without it, cargo repairs a Cargo.lock
      # that is out of date, and the check passes.
      locked = {
        cargoBuildFlags = [ "--locked" ];
        cargoTestFlags = [ "--locked" ];
      };
      # The program that contains the plugins and writes the settings into them.
      program =
        pkgs:
        pkgs.rustPlatform.buildRustPackage {
          inherit (locked) cargoBuildFlags cargoTestFlags;
          pname = "buzz-plugins";
          version = "0.1.0";
          src = nixpkgs.lib.fileset.toSource {
            root = ./.;
            fileset = nixpkgs.lib.fileset.unions [
              ./plugins
              ./programs/buzz-plugins
              ./programs/common
              ./settings.example.json
            ];
          };
          sourceRoot = "source/programs/buzz-plugins";
          cargoLock.lockFile = ./programs/buzz-plugins/Cargo.lock;
          meta = {
            description = "Writes the settings of one installation into the plugins";
            license = nixpkgs.lib.licenses.mit;
            mainProgram = "buzz-plugins";
          };
        };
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
            nativeBuildInputs = [ (program pkgs) ];
            settings = builtins.toJSON settings;
            passAsFile = [ "settings" ];
          }
          ''
            buzz-plugins --settings "$settingsPath" --out "$out" ${nixpkgs.lib.escapeShellArgs plugins}
          '';

      # The programs in `programs/`. GitHub Actions builds them for each system.
      packages = eachSystem (pkgs: {
        buzz-plugins = program pkgs;

        buzz-gomodel = pkgs.rustPlatform.buildRustPackage {
          inherit (locked) cargoBuildFlags cargoTestFlags;
          pname = "buzz-gomodel";
          version = "0.1.0";
          src = programSource ./programs/buzz-gomodel;
          sourceRoot = "source/buzz-gomodel";
          cargoLock.lockFile = ./programs/buzz-gomodel/Cargo.lock;
          nativeCheckInputs = [ pkgs.cacert ];
          meta = {
            description = "Gives the gateway keys and the speech to the GoModel plugins";
            license = nixpkgs.lib.licenses.mit;
          };
        };

        buzz-remote-hosted = pkgs.rustPlatform.buildRustPackage {
          inherit (locked) cargoBuildFlags cargoTestFlags;
          pname = "buzz-remote-hosted";
          version = "0.1.0";
          src = programSource ./programs/buzz-remote-hosted;
          sourceRoot = "source/buzz-remote-hosted";
          cargoLock.lockFile = ./programs/buzz-remote-hosted/Cargo.lock;
          nativeCheckInputs = [ pkgs.cacert ];
          # A separate Nostr program verifies the signature in the tests.
          preCheck = "export NAK=${nixpkgs.lib.getExe pkgs.nak}";
          meta = {
            description = "Signs the requests of the plugins to the hosted API";
            license = nixpkgs.lib.licenses.mit;
            mainProgram = "buzz-remote-hosted";
          };
        };
      });

      checks = eachSystem (pkgs: rec {
        # All checks in one build.
        default = pkgs.linkFarm "buzz-plugins-checks" {
          inherit tests privacy render;
          inherit (self.packages.${pkgs.stdenv.hostPlatform.system})
            buzz-gomodel
            buzz-plugins
            buzz-remote-hosted
            ;
        };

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
              BUZZ_PLUGINS=${nixpkgs.lib.getExe (program pkgs)} node --test tests/*.test.mjs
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
