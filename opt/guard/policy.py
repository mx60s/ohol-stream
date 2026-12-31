"""Apply the same decision-note, wait and wording policy as West 48/49."""
def install(relay,wait_log=None,wording_log=None):
    import intent,waits,community
    assert not getattr(relay,'_harvest_installed',False)
    assert relay.MODEL=='deepseek/deepseek-v4.1-flash-1214' and relay.PROVIDER=='Wafer'
    assert intent.relay is relay
    PilotRelay=intent.install()
    waits.install(relay,wait_log)
    community.install(relay,wording_log)
    relay._harvest_installed=True
    return PilotRelay
