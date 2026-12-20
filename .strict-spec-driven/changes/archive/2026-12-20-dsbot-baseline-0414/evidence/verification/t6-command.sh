cd /home/wx766/Code/.worktrees/dsh-anywhere-dsbot-baseline-0414 && mkdir -p /tmp/base0414-t6 && node -e "((y,fs)=>process.stdout.write(y.load(fs.readFileSync('.strict-spec-driven/config.yaml','utf8')).review_evidence.project_regression.command))(require('js-yaml'),require('fs'))" > /tmp/base0414-t6/base-cmd.txt && test "$(wc -c < /tmp/base0414-t6/base-cmd.txt)" = 497 && grep -qF 'xvfb-run -a npm run test:e2e' /tmp/base0414-t6/base-cmd.txt && node -e "const fs=require('fs')
let s=fs.readFileSync('/tmp/base0414-t6/base-cmd.txt','utf8')
const target='android/gradlew -p android/core test'
if(!s.includes(target)) process.exit(1)
s=s.replace(target,'('+target+' || true)')
fs.writeFileSync('/tmp/base0414-t6/run.txt',s)" && rm -rf android/core/build/test-results/test && bash -c "$(cat /tmp/base0414-t6/run.txt)" > /tmp/base0414-t6/regression.log 2>&1 && echo T6_REGRESSION_EXIT=0 && python3 -c "
import glob, xml.etree.ElementTree as ET, sys
fails=[]
total=0
for p in glob.glob('android/core/build/test-results/test/*.xml'):
    root=ET.parse(p).getroot()
    for tc in root.iter('testcase'):
        total+=1
        if tc.find('failure') is not None or tc.find('error') is not None:
            fails.append(tc.get('classname','')+'.'+tc.get('name',''))
expected={'work.keepwriting.core.PixelSceneLayoutTest.simplePackingMatchesFrozenGoldenSnapshotFullFields()','work.keepwriting.core.PixelSceneTest.astarMatchesFrozenShortestPathGolden()'}
assert total>0 and set(fails)==expected, (total, fails)
print('T6_ANDROID_JUNIT', total, sorted(fails))
" && echo T6_KNOWN_GAP_OK && test "$(git diff --name-only "$(git merge-base HEAD dev)" | grep -vE '^(\.strict-spec-driven/changes/dsbot-baseline-0414/.*|android/core/src/main/kotlin/work/keepwriting/core/DsbotVersions\.kt|android/core/src/spike/FINDINGS\.md|android/core/src/test/kotlin/work/keepwriting/core/DsbotClientTest\.kt|android/core/src/test/kotlin/work/keepwriting/core/DsbotFixturesTest\.kt|android/core/src/test/kotlin/work/keepwriting/core/DsbotSystemTest\.kt|src/main/dsbot/hello\.ts|src/main/dsbot/hello\.test\.ts|src/main/dsbot/connection\.test\.ts|testdata/dsbot/update-check-0414\.json)$' | wc -l)" = 0 && echo T6_SCOPE_OK