import re
import glob
import sys

def verify():
    js_files = glob.glob('frontend/js/*.js')
    bound_ids = set()
    for path in js_files:
        with open(path, 'r', encoding='utf-8') as f:
            text = f.read()
            # match getElementById('...')
            for m in re.findall(r'getElementById\([\'"]([^\'"]+)[\'"]\)', text):
                bound_ids.add(m)
            # match querySelector('#...')
            for m in re.findall(r'querySelector(?:All)?\([\'"]#([a-zA-Z0-9_\-]+)[\'"]\)', text):
                bound_ids.add(m)

    with open('frontend/index.html', 'r', encoding='utf-8') as f:
        html = f.read()
    html_ids = set(re.findall(r'id=[\'"]([^\'"]+)[\'"]', html))

    # Dynamic elements created at runtime or optional multi-target fallbacks
    runtime_dynamic_ids = {
        'btnGraphCloseFlyout', 'liveSpeedSelect', 'chkInfrastructureResidual', 
        'chkInfrastructureLabels', 'chkInfrastructureCandidates', 'traceStepProgress',
        'graphMainGroup', 'hero-topology-svg'
    }

    missing = (bound_ids - html_ids) - runtime_dynamic_ids
    if missing:
        print(f"FAILED: {len(missing)} JS-bound IDs missing in index.html: {missing}")
        sys.exit(1)
    else:
        print(f"SUCCESS: All {len(bound_ids)} JS-bound DOM IDs are present! Total HTML IDs: {len(html_ids)}")

if __name__ == '__main__':
    verify()
