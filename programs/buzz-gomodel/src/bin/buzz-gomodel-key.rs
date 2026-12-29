//! Prints the gateway key of the plugins `gomodel-decisions` and
//! `gomodel-read-aloud`.

fn main() -> std::process::ExitCode {
    buzz_gomodel::key::main("buzz-gomodel-key")
}
