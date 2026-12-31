"""Link a standalone, no-listener terrain reader from the completed game build.

    python3 build_probe.py /opt/ohol/OneLife/server /opt/spawn-probe

No output is written in the server's source or object directory.
"""
import hashlib
from pathlib import Path
import re
import subprocess
import sys
import tempfile


def build(server, output):
    server, output = Path(server).resolve(strict=True), Path(output).absolute()
    if output.is_relative_to(server) or output.is_symlink():
        raise ValueError("Write the probe outside the game server build")
    binary = server / "OneLifeServer"
    original = hashlib.sha256(binary.read_bytes()).digest()
    source = (server / "server.cpp").read_text()
    marker = 'int main( int inNumArgs, const char **inArgs ) {'
    stop = '    if( MTSGameTime::turnClock() ) {\n        initPeriodicPlacements();\n        }'
    if (source.count(marker) != 1 or source.count(stop) != 1 or
            not source.index("if( initMap() != true )") < source.index(stop) < source.index("new SocketServer(")):
        raise RuntimeError("Native entry point differs from the surveyed engine")
    source = source.replace(marker, '#include "survey.h"\n' + marker + """
    if(inNumArgs == 2 && strcmp(inArgs[1],"--graves") == 0) return surveyGraves();
    if(inNumArgs != 2 || strcmp(inArgs[1],"--survey") != 0) return 45;
""")
    source = source.replace(stop, stop + """
    int surveyStatus = surveyForFounders();
    MTSGameTime::turnShutdown();
    quitCleanup();
    return surveyStatus;
""")
    # Reuse the stock compiler flags and already built object list. Avoid touching
    # Make's normal dependency files or invoking any existing build targets.
    makefile = (server / "Makefile").read_text()
    makefile = re.sub(r"(?m)^include[ \t]+\$[^\n]+", "", makefile)
    makefile += r"""
.PHONY: survey-only
survey-only:
	${COMPILE} -I. -o "$(TEMPROOT)/survey.o" "$(TEMPROOT)/survey.cpp"
	${EXE_LINK} -o "$(TEMPROOT)/probe" "$(TEMPROOT)/survey.o" $(filter-out server.o,${LAYER_OBJECTS}) ${NEEDED_MINOR_GEMS_OBJECTS} ${ICON_FILE} ${COMMON_LIBS} ${PLATFORM_LINK_FLAGS}
"""
    with tempfile.TemporaryDirectory(dir=output.parent, prefix="probe-") as d:
        d = Path(d)
        (d/"survey.h").write_bytes(Path(__file__).with_name("survey.h").read_bytes())
        (d/"survey.cpp").write_text(source)
        subprocess.run(["make", "-f", "-", "-s", f"TEMPROOT={d}", "survey-only"],
                       input=makefile, text=True, cwd=server, check=True, timeout=180)
        if hashlib.sha256(binary.read_bytes()).digest() != original:
            raise RuntimeError("The game executable changed during the probe build")
        (d/"probe").replace(output)
    print("Probe SHA256", hashlib.sha256(output.read_bytes()).hexdigest())


if __name__ == "__main__":
    build(*sys.argv[1:])
