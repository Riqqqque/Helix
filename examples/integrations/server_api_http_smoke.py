import base64
import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import tarfile
import time
import uuid
import zipfile

if os.environ.get('HELIX_DISPOSABLE_API_TEST') != '1':
    raise SystemExit('Run only in the disposable linux-test Docker target, with HELIX_DISPOSABLE_API_TEST=1')
sys.path.insert(0, str(Path(__file__).resolve().parent))
from helix_client import HelixClient, HelixTokenClient, HelixError

# A real import checks the host's 2 GiB free-space reserve. Docker's
# default shared-memory filesystem is too small even for this tiny fixture.
root = Path('/probe-fixtures/server-api-probe')
general_storage = Path('/probe-general-storage')
general_storage.mkdir(mode=0o700)
root.mkdir(mode=0o755,parents=True)
for name in ('state', 'instances', 'backups', 'socket'):
    (root / name).mkdir(mode=0o755)
broker_config = Path('/probe-broker.json')
broker_config.write_text(json.dumps({'socket': str(root / 'socket/privd.sock'), 'managed_roots':[str(general_storage)],
    'host_control': {'docker_binary':'/bin/true','systemctl_binary':'/bin/true','systemd_run_binary':'/bin/true','systemd_analyze_binary':'/bin/true','broker_binary':'/tmp/helix-privd','broker_config_path':'/probe-broker.json'},
    'network': {'docker_binary':'/bin/true'},
    'native': {'state_root':str(root / 'state'), 'instance_root':str(root / 'instances'),
               'backup_root':str(root / 'backups'), 'docker_binary':'/bin/true'}}))
broker_config.chmod(0o600)
data = Path('/probe-data')
data.mkdir(mode=0o700)
os.chown(data,10001,10001)
web = Path('/probe-web')
web.mkdir(mode=0o755)
(web / 'index.html').write_text('<!doctype html><title>Helix API test</title>')
config = Path('/probe.toml')
config.write_text('[server]\nlisten = "127.0.0.1:8080"\n[paths]\ndata_dir = "/probe-data"\nweb_root = "/probe-web"\n')
runner = ['setpriv','--reuid=10001','--regid=10001','--clear-groups']
setup = subprocess.run(runner + ['/tmp/helixctl','--config',str(config),'setup-token'],check=True,capture_output=True,text=True)
tokens = re.findall(r'^[A-Za-z0-9_-]{43}$', setup.stdout, flags=re.MULTILINE)
assert len(tokens)==1
password = secrets.token_hex(32)
processes = []

def expect_failure(callback, status=400):
    try:
        callback()
        raise AssertionError('expected rejection')
    except HelixError as e:
        assert e.status == status, (e.status,e.code)

with open('/probe-api.log','w') as log:
    try:
        broker = subprocess.Popen(['/tmp/helix-privd','--config',str(broker_config)],stdout=log,stderr=log)
        processes.append(broker)
        deadline = time.monotonic()+15
        while not (root / 'socket/privd.sock').exists():
            assert broker.poll() is None and time.monotonic()<deadline, 'broker failed to start'
            time.sleep(0.1)
        os.chown(root / 'socket/privd.sock',0,10001)
        ids = []
        # Real native registry and file broker; no game process or Docker socket in this sandbox.
        for game, software in [('minecraft','paper'),('minecraft','pumpkin'),('minecraft','custom'),
                               ('vrising','vanilla'),('valheim','vanilla'),('terraria','vanilla')]:
            identity = str(uuid.uuid4())
            ids.append('helix:'+identity)
            instance = root / 'instances' / identity
            instance.mkdir(mode=0o750)
            (instance / 'config.txt').write_text('old')
            manifest = {'schema_version':1,'kind':game,'id':identity,'name':'Fixture '+game,'instance_name':'fixture-'+identity,
                'container_name':'helix-game-'+identity,'software':software,'minecraft_version':'1.21.1','build':'fixture',
                'java_version':21,'runtime_image':'fixture','artifact_url':'https://example.invalid/server.jar',
                'artifact_sha256':'a'*64,'memory_mb':1024,'max_players':2,'game_port':25565,'rcon_port':30000,
                'rcon_password':secrets.token_hex(16),'start_on_boot':False,'run_uid':10001,'created_at_unix_ms':1}
            (root / 'state' / (identity+'.json')).write_text(json.dumps(manifest))
            backup_dir = root / 'backups' / identity
            backup_dir.mkdir()
            (backup_dir / '1787799939239.tar.gz').write_bytes(gzip.compress(b'fixture archive'))
        environment = {**os.environ,'HELIX_PRIVD_SOCKET':str(root / 'socket/privd.sock')}
        daemon = subprocess.Popen(runner + ['/tmp/helixd','--config',str(config)],env=environment,stdout=log,stderr=log)
        processes.append(daemon)
        client = HelixClient('http://127.0.0.1:8080',timeout=5)
        deadline = time.monotonic()+15
        while True:
            try:
                client.request('GET','/api/v1/setup/status')
                break
            except HelixError:
                assert daemon.poll() is None and time.monotonic()<deadline
                time.sleep(0.1)
        expect_failure(lambda:client.server_capabilities(ids[0]),401)
        client.request('POST','/api/v1/setup/owner',{'bootstrapToken':tokens[0],'loginName':'integration.test','displayName':'Integration Test','password':password})
        client.login('integration.test',password)
        assert client.request('GET','/api/v1/openapi.json') == json.loads(Path('/build/docs/openapi.json').read_text())
        pack = io.BytesIO()
        with zipfile.ZipFile(pack, 'w') as archive:
            archive.writestr('mods/disguised.jar', b'not a JAR')
            archive.writestr('config/example.toml', b'example=true')
            archive.writestr('saves/world/level.dat', b'never install')
        upload = '/api/v1/files/upload/'
        started_pack = client.request('POST', upload+'begin', {
            'target': {'kind':'client_pack'}, 'name':'unexpected.zip', 'expected_size':len(pack.getvalue())})
        chunk = {'purpose':'client_pack', 'upload_id':started_pack['upload_id']}
        client.request('POST',upload+'chunk',{**chunk,'offset':0,'data_base64':base64.b64encode(pack.getvalue()).decode()})
        source = client.request('POST',upload+'finish',chunk)['path']
        review = '/api/v1/servers/minecraft/modpacks/review'
        spec = {'source_path':source,'minecraft_version':'1.21.1','loader':'fabric','loader_version':'0.16.14'}
        expect_failure(lambda:client.request('POST',review,{**spec,'source_path':str(uuid.uuid4())+'.zip'}),403)
        ticket = client.request('POST',review,spec)
        report = client.wait_for_job(ticket['job_id'],timeout=15,interval=0.1)['result']
        assert report['can_apply'] is False and report['quarantined']==['mods/disguised.jar']
        assert report['ignored']==['saves/world/level.dat'] and report['install']==['config/example.toml']
        assert len(report['review_id'])==64 and not list((root/'instances').glob('.helix-review-*'))
        print('PASS: dashboard smart review, upload ownership, corrupt JAR, ignored world, empty pack block.')
        policy_path = '/api/v1/servers/' + ids[0] + '/backup-policy'
        policy = {'keep_count': 0, 'keep_days': 0}
        initial = client.request('PUT', policy_path, policy)
        assert initial['policy']['compression'] == 'gzip'
        if initial['policy']['zstd_available']:
            selected = client.request('PUT', policy_path, {**policy, 'compression': 'zstd'})
            assert selected['policy']['compression'] == 'zstd'
            assert client.request('PUT', policy_path, policy)['policy']['compression'] == 'zstd'
            compressed = subprocess.check_output(['/usr/bin/zstd', '-q', '-c'], input=b'archive')
            (root / 'backups' / ids[0].split(':')[1] / '1787799939241.tar.zst').write_bytes(compressed)
            client.download_backup(ids[0], '1787799939241', '/probe-backup.tar.zst')
            assert Path('/probe-backup.tar.zst').read_bytes() == compressed
        server_uuid = ids[0].split(':')[1]
        archive = root / 'backups' / server_uuid / '1787799939242.tar.gz'
        with tarfile.open(archive, 'w:gz') as tar:
            tar.add(root / 'instances' / server_uuid / 'config.txt', arcname='config.txt')
        (archive.parent / '1787799939242.json').write_bytes((root / 'state' / (server_uuid+'.json')).read_bytes())
        backups_url = '/api/v1/servers/' + ids[0] + '/backups'
        check_url = backups_url + '/1787799939242/verify'
        dispatched = client.request('POST', check_url, {})
        checked = client.wait_for_job(dispatched['job_id'],timeout=15,interval=0.1)
        assert checked['kind'] == 'backup_verify' and checked['status'] == 'complete'
        def receipt():
            return next(item for item in client.request('GET', backups_url)['backups']
                        if item['id']=='1787799939242')['checked_at_unix_ms']
        assert receipt() > 0
        archive.write_bytes(archive.read_bytes()[:-1])
        assert receipt() is None
        print('PASS: backup check and invalidation after archive damage.')
        local = Path('/probe-source.bin')
        local.write_bytes(bytes(range(256))*5000)  # Multi-chunk transfer, not a tiny single-write shortcut.
        large = gzip.compress(local.read_bytes(), compresslevel=0)
        (root / 'backups' / ids[0].split(':')[1] / '1787799939240.tar.gz').write_bytes(large)
        client.download_backup(ids[0], '1787799939240', '/probe-backup.tar.gz')
        assert Path('/probe-backup.tar.gz').read_bytes() == large
        for index, server_id in enumerate(ids):
            cap = client.server_capabilities(server_id)
            # The current Pumpkin build lacks RCON. Paper and the custom Java server have it.
            assert cap['files'] is True and cap['console_commands'] == (index in (0, 2))
            entries = list(client.iter_server_directory(server_id))
            assert len(entries)==1
            old = client.server_files(server_id,'read',path='config.txt')
            new = client.server_files(server_id,'write',path='config.txt',content='new',expected_revision=old['revision'])
            expect_failure(lambda:client.server_files(server_id,'write',path='config.txt',content='wrong',expected_revision=old['revision']))
            assert client.server_files(server_id,'read',path=new['recovery_path'])['content']=='old'
            client.server_files(server_id,'mkdir',path='assets')
            client.upload_file(server_id,local,'assets/plugin.bin')
            output = Path('/probe-download-'+str(index))
            client.download_file(server_id,'assets/plugin.bin',output)
            assert output.read_bytes()==local.read_bytes()
            expect_failure(lambda:client.server_files(server_id,'read',path='../../etc/passwd'))
            backup_path = '/api/v1/servers/'+server_id+'/backups/1787799939239/download'
            stat = client.request('POST',backup_path,{'action':'stat'})
            chunk = client.request('POST',backup_path,{'action':'download','offset':0,'length':1024,'expected_revision':stat['revision']})
            assert gzip.decompress(base64.b64decode(chunk['data_base64']))==b'fixture archive'
        client.transfer_file(ids[0],'assets/plugin.bin',ids[1],'assets/copy.bin')
        valheim_path = '/api/v1/servers/' + ids[4] + '/valheim'
        valheim = client.request('POST', valheim_path, {'action': 'status'})
        assert valheim['settings']['world'] == 'Dedicated'
        settings = {**valheim['settings'], 'world': 'Persistent world', 'password': 'test-only-password',
                    'crossplay': True, 'save_interval': 900, 'modifiers': {'resources': 'more'}}
        saved = client.request('POST', valheim_path, {'action': 'save_settings', 'expected_revision': valheim['expected_revision'], 'settings': settings})
        assert saved['settings'] == settings
        assert client.request('POST', valheim_path, {'action': 'status'})['settings'] == settings
        expect_failure(lambda: client.request('POST', valheim_path, {'action': 'save_settings', 'expected_revision': valheim['expected_revision'], 'settings': settings}))
        expect_failure(lambda: client.request('POST', '/api/v1/servers/' + ids[0] + '/valheim', {'action': 'status'}))
        assert client.server_files(ids[1],'stat',path='assets/copy.bin')['size']==local.stat().st_size
        started = client.server_files(ids[0],'upload_begin',path='unfinished',size=1,sha256=hashlib.sha256(b'x').hexdigest())
        expect_failure(lambda:client.server_files(ids[1],'upload_status',upload_id=started['upload_id']))
        client.server_files(ids[0],'upload_abort',upload_id=started['upload_id'])
        expect_failure(lambda:client.server_files('amp:unrelated','read',path='config.txt'))
        issued=client.request('POST','/api/v1/auth/server-tokens',{'name':'smoke','servers':[ids[0]],'permissions':['view','files.read','files.write','backups.read'],'expires_in_days':1})
        scoped=HelixTokenClient('http://127.0.0.1:8080',issued['token'])
        assert scoped.server_capabilities(ids[0])['files'] is True
        expect_failure(lambda:scoped.execute('verify_backup',instance_id=ids[0],backup_id='1787799939242'),403)
        scoped.upload_file(ids[0],local,'scoped.bin')
        scoped.download_file(ids[0],'scoped.bin','/probe-scoped-download')
        assert Path('/probe-scoped-download').read_bytes()==local.read_bytes()
        scoped.download_backup(ids[0], '1787799939240', '/probe-scoped-backup.tar.gz')
        assert Path('/probe-scoped-backup.tar.gz').read_bytes() == large
        expect_failure(lambda:scoped.download_backup(ids[1],'1787799939239','/probe-forbidden.tar.gz'),403)
        expect_failure(lambda:scoped.server_capabilities(ids[1]),403)
        expect_failure(lambda:scoped.server_action(ids[0],'kill'),403)
        expect_failure(lambda:scoped.execute('host_inventory'),403)
        expect_failure(lambda:scoped.execute('valheim_manage',instance_id=ids[4],request={'action':'status'}),403)
        expect_failure(lambda:scoped.execute('job_status',job_id='not-owned'),403)
        # The disposable host has no Java or Docker. Reject EULA before any
        # network or game activity and prove the queued job stays token-private.
        spec = dict(name="Token test", software="vanilla", version="1.21.1", level_seed="9000",
                    online_mode=False, network_exposure="loopback", memory_mb=1024, max_players=2,
                    start_on_boot=False, eula_accepted=False)
        expect_failure(lambda: scoped.create_server("minecraft", spec), 403)
        creator = client.request('POST', '/api/v1/auth/server-tokens',
                                 dict(name='provision', servers=[], permissions=['create'], expires_in_days=1))
        with_token = HelixTokenClient('http://127.0.0.1:8080', creator['token'])
        expect_failure(lambda: with_token.server_capabilities(ids[0]), 403)
        expect_failure(lambda: with_token.create_benchmark(spec), 403)
        expect_failure(lambda: with_token.tick_metrics(ids[0]), 403)
        expect_failure(lambda: scoped.player_load(ids[0], players=1, duration_seconds=10), 403)
        expect_failure(lambda: with_token.create_server("minecraft", {**spec, "network_exposure": "public"}), 403)
        expect_failure(lambda: with_token.create_server("minecraft", {**spec, "software":"custom",
                        "custom_jar":{"java_version":21,"source_path":"/not-an-upload.jar"}}), 403)
        expect_failure(lambda: with_token.execute("begin_file_upload", target={"kind":"directory", "parent":"/"},
                        name="forbidden", expected_size=8), 403)
        job_id = with_token.create_server("minecraft", spec)["job_id"]
        expect_failure(lambda: scoped.wait_job(job_id, timeout_seconds=0), 403)
        result = with_token.wait_job(job_id, timeout_seconds=3)
        assert result["status"] == "failed" and "EULA" in result["error"], result
        assert with_token.job_status(job_id)["id"] == job_id
        expect_failure(lambda: with_token.server_capabilities(ids[0]), 403)
        client.request('DELETE','/api/v1/auth/server-tokens/'+creator['id'],{})
        client.request('DELETE','/api/v1/auth/server-tokens/'+issued['id'],{})
        expect_failure(lambda:scoped.server_capabilities(ids[0]),401)
        client.logout()
        expect_failure(lambda:client.server_capabilities(ids[0]),401)
        print('PASS: actual HTTP, sessions, broker, all six native game/software cases, multi-chunk uploads/downloads, cross-server transfer, revisions, recovery, backup export, path and upload-scope rejection.')
    except Exception:
        log.flush()
        print(Path('/probe-api.log').read_text()[-5000:], file=sys.stderr)
        raise
    finally:
        for process in reversed(processes):
            process.terminate()
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=5)
