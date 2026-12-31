// Compiled only into a separate program. All map access is in a disposable
// copy. Reading the map in OHOL can change it, even while the clock is paused.
static bool surveyDanger( int id ) {
    ObjectRecord *o = id > 0 ? getObject( id ) : NULL;
    return o != NULL && o->permanent && o->deadlyDistance > 0;
}

static int surveyForFounders() {
    int cx, cy, r;
    double t;
    FILE *f = fopen( "survey-spec.txt", "r" );
    if( ! f ) return 35;
    int n = fscanf( f, "%d %d %d %lf", &cx, &cy, &r, &t );
    fclose( f );
    if( n != 4 || r < 0 || r > 320 || cx < -1000000 || cx > 1000000 ||
        cy < -1000000 || cy > 1000000 || ! MTSGameTime::turnClock() ||
        ! MTSGameTime::paused() || fabs( MTSGameTime::getCurrentTime() - t ) > 0.01 )
        return 36;
    FILE *out = fopen( "survey.txt", "w" );
    if( ! out ) return 37;
    // Save the input state, including animal locations before any due motion.
    const int width = r*2+1;
    int *raw = new int[width*width];
    int i=0;
    for( int y=cy-r; y<=cy+r; y++ )
        for( int x=cx-r; x<=cx+r; x++ )
            raw[i++] = getMapObjectRaw( x, y );
    for( int y=cy-r; y<=cy+r; y++ )
        for( int x=cx-r; x<=cx+r; x++ )
            getMapObject( x, y );
    i=0;
    for( int y=cy-r; y<=cy+r; y++ ) {
        for( int x=cx-r; x<=cx+r; x++ ) {
            int before = raw[i++];
            int id = getMapObject( x, y );
            ObjectRecord *o = id > 0 ? getObject( id ) : NULL;
            int base = o ? ( o->isUseDummy ? o->useDummyParent :
                             o->isVariableDummy ? o->variableDummyParent : o->id ) : 0;
            // Same predicate as handFood in the client. Do not count foods
            // needing tools, digging, processing, or a second combination.
            TransRecord *hand = o ? getTrans( 0, id ) : NULL;
            int given = hand ? hand->newActor : o && !o->permanent ? id : 0;
            ObjectRecord *food = given > 0 ? getObject( given ) : NULL;
            if( ! food || food->foodValue <= 0 ) given=0;
            // A real bowl-dipping transition, so empty ponds do not qualify.
            TransRecord *bowl = o ? getTrans( 235, id ) : NULL;
            int water = bowl && ( bowl->newActor == 382 || bowl->newActor == 4818 );
            bool danger = surveyDanger( before ) || surveyDanger( id );
            bool usable = mtsEveSpotUsable( x, y );
            if( fprintf( out, "%d %d %d %d %d %d %d %d %d %d %d\n",
                         x, y, id, getMapFloor(x,y), getMapBiome(x,y), before,
                         given, water, (int)danger, (int)usable, base ) < 0 )
                return 38;
        }
    }
    delete [] raw;
    return fclose( out ) == 0 ? 0 : 39;
}

// Iterate only a private disposable copy. The production map initialization
// discards grave.db on startup. This branch never runs map initialization.
#include "lineardb3.h"
#include "dbCommon.h"
static int surveyGraves() {
    LINEARDB3 db;
    if( LINEARDB3_open(&db, "copied-graves.db", 0, 80000, 8, 4) )
        return 41;
    LINEARDB3_Iterator it;
    LINEARDB3_Iterator_init(&db, &it);
    FILE *out = fopen("graves.txt", "w");
    if(!out) return 42;
    unsigned char key[8], val[4];
    int result;
    while((result = LINEARDB3_Iterator_next(&it, key, val)) > 0) {
        if(fprintf(out, "%d %d %d\n", valueToInt(key), valueToInt(key+4),
                   valueToInt(val)) < 0) return 43;
    }
    LINEARDB3_close(&db);
    return result < 0 || fclose(out) != 0 ? 44 : 0;
}
