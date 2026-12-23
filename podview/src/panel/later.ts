// Everything the page does not need at its start, as one chunk: every screen but Hjem, Skærm og enhed and »Afspil på«.
// It is fetched beside the start (screen-chunks.ts), so no tap waits for code and a page left open across an update
// already has it. Ro, Hjem, the player, the alarm and Chad are in the start.
export {AnswersScreen} from './screens/Answers';
export {FindMusicScreen} from './screens/FindMusic';
export {HouseScreen} from './screens/House';
export {LightsScreen} from './screens/Lights';
export {RadioScreen} from './screens/Radio';
export {RecipeScreen, RecipesScreen} from './screens/Recipes';
export {RoomSheet} from './screens/room-sheet';
export {RobotScreen} from './screens/Robot';
export {TasksScreen} from './screens/Tasks';
export {TimersScreen} from './screens/Timers';
export {VehicleScreen} from './screens/Vehicle';
export {WeatherScreen} from './screens/Weather';
export {ScreenSettings} from './ScreenSettings';
